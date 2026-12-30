// ligature-relay: passes requests from Ligatures to your Mac and the answers back. The Mac keeps
// one WebSocket open to it, so nothing on the Mac has to be reachable from outside. One Relay per
// person. Messages only pass through: nothing here is stored or logged.
import { DurableObject } from 'cloudflare:workers';

/** The Mac pings every 25 seconds. Past this, it’s asleep, off or offline. */
const QUIET = 70_000;

type Reply = { ok: true; result: unknown } | { ok: false; code: string; error?: string };

export class Relay extends DurableObject {
  private waiting = new Map<string, { ws: WebSocket; done: (r: Reply) => void }>();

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
      return Response.json(await this.call(op, args, timeout));
    }
    return new Response('Not found', { status: 404 });
  }

  private call(op: string, args: unknown, timeout: number): Promise<Reply> {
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
        ws.send(JSON.stringify({ id, op, args }));
      } catch {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve({ ok: false, code: 'mac_offline' });
      }
    });
  }

  webSocketMessage(_ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== 'string') return;
    let m: { id?: string } & Reply;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    const w = m.id ? this.waiting.get(m.id) : undefined;
    if (!w) return;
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
