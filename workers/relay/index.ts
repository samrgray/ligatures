// ligature-relay: passes requests from Ligatures to your Mac and the answers back. The Mac keeps
// one WebSocket open to it, so nothing on the Mac has to be reachable from outside. One Relay per
// person. Messages only pass through: nothing here is stored or logged.
import { DurableObject } from 'cloudflare:workers';

/** The Mac pings every 25 seconds. Past this, it’s asleep, off or offline. */
const QUIET = 70_000;

/** Photos and other files go as binary frames: the request’s 36-character ID, then a piece of the file. */
const PIECE = 512 * 1024;
const FILE_MAX = 40 * 1024 * 1024;

type Reply = { ok: true; result: unknown; file?: { type: string; size: number; body: ReadableStream } } | { ok: false; code: string; error?: string };

export class Relay extends DurableObject {
  private waiting = new Map<string, { ws: WebSocket; done: (r: Reply) => void }>();
  /** Files on their way out to whoever asked, a piece at a time. */
  private streams = new Map<string, { ws: WebSocket; left: number; out: ReadableStreamDefaultController<Uint8Array> }>();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    // Answered without waking this object up, so an idle Mac costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private mac(): WebSocket | null {
    const heard = (ws: WebSocket) => Math.max(this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0, (ws.deserializeAttachment() as { at: number }).at);
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
    const ws = open.sort((a, b) => heard(b) - heard(a))[0];
    return ws && Date.now() - heard(ws) < QUIET ? ws : null;
  }

  private drop(code: number, reason: string) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(code, reason);
      } catch {
        /* already gone */
      }
      this.lost(ws);
    }
  }

  /** Anything still waiting on this connection won’t be answered. */
  private lost(ws: WebSocket) {
    for (const [id, w] of this.waiting) {
      if (w.ws !== ws) continue;
      this.waiting.delete(id);
      w.done({ ok: false, code: 'mac_lost' });
    }
    for (const [id, s] of this.streams) {
      if (s.ws !== ws) continue;
      this.streams.delete(id);
      s.out.error(new Error('mac_lost'));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/connect') {
      this.drop(4000, 'Replaced by a newer connection');
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ at: Date.now() });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path === '/status') return Response.json({ online: !!this.mac() });
    if (path === '/disconnect') {
      this.drop(4001, 'Disconnected in Ligatures');
      return Response.json({ ok: true });
    }
    if (path === '/call') {
      const { op, args, timeout } = await request.json<{ op: string; args: unknown; timeout: number }>();
      const r = await this.call(op, args, timeout);
      return r.ok && r.file ? new Response(r.file.body, { headers: { 'content-type': r.file.type, 'x-size': String(r.file.size) } }) : Response.json(r);
    }
    if (path === '/upload') {
      if (Number(request.headers.get('content-length')) > FILE_MAX) return Response.json({ ok: false, code: 'too_big' });
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length || bytes.length > FILE_MAX) return Response.json({ ok: false, code: 'too_big' });
      const about = JSON.parse(decodeURIComponent(request.headers.get('x-about') ?? '%7B%7D')) as object;
      return Response.json(await this.call('upload', { ...about, type: request.headers.get('content-type') }, 110_000, bytes));
    }
    return new Response('Not found', { status: 404 });
  }

  private call(op: string, args: unknown, timeout: number, file?: Uint8Array): Promise<Reply> {
    const ws = this.mac();
    // mac_offline means the Mac never got it; the other two mean it may have.
    if (!ws) return Promise.resolve({ ok: false, code: 'mac_offline' });
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ ok: false, code: 'mac_timeout' });
      }, timeout);
      this.waiting.set(id, {
        ws,
        done: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      });
      try {
        ws.send(JSON.stringify({ id, op, args, ...(file ? { size: file.length } : {}) }));
        for (let i = 0; file && i < file.length; i += PIECE) {
          const piece = file.subarray(i, i + PIECE);
          const frame = new Uint8Array(36 + piece.length);
          frame.set(new TextEncoder().encode(id));
          frame.set(piece, 36);
          ws.send(frame);
        }
      } catch {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve({ ok: false, code: 'mac_offline' });
      }
    });
  }

  webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== 'string') {
      const id = new TextDecoder().decode(data.slice(0, 36));
      const s = this.streams.get(id);
      if (!s) return;
      const piece = new Uint8Array(data, 36);
      s.left -= piece.length;
      s.out.enqueue(piece);
      if (s.left > 0) return;
      this.streams.delete(id);
      return s.out.close();
    }
    let m: { id?: string; file?: { type: string; size: number } } & Omit<Reply & { ok: boolean }, 'file'> & { result?: unknown; code?: string; error?: string };
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    const w = m.id ? this.waiting.get(m.id) : undefined;
    if (!w) return;
    if (m.ok && m.file && m.file.size > 0 && m.file.size <= FILE_MAX) {
      const { type, size } = m.file;
      const id = m.id!;
      this.waiting.delete(id);
      // The pieces follow, and go straight through.
      const body = new ReadableStream<Uint8Array>({
        start: (out) => void this.streams.set(id, { ws, left: size, out }),
        cancel: () => void this.streams.delete(id),
      });
      return w.done({ ok: true, result: null, file: { type: String(type), size, body } });
    }
    this.waiting.delete(m.id!);
    w.done(m.ok ? { ok: true, result: m.result } : { ok: false, code: String(m.code ?? 'mac_error'), error: m.error });
  }

  webSocketClose(ws: WebSocket) {
    this.lost(ws);
  }

  webSocketError(ws: WebSocket) {
    this.lost(ws);
  }
}

export default {
  fetch: () => new Response('Not found', { status: 404 }),
} satisfies ExportedHandler;
