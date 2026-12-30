// Optional extras for the Ligatures helper: who’s typing, and showing that you are. Beeper doesn’t
// offer either. Each is off until typing.sh turns it on, and neither depends on the other:
//   Signal    signal-cli, linked to your account as one more device
//   iMessage  a BlueBubbles server on this Mac, which needs two macOS protections off
// signal-cli hands over everything it receives; all but the typing is dropped here, unread and unlogged.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const digits = (s) => /^\+\d{7,15}$/.exec(String(s ?? '').replace(/[\s().-]/g, ''))?.[0] ?? '';
const RETRY = [5_000, 15_000, 60_000, 300_000];

/** Who’s typing now, by number, address or Signal ID, each until a moment after we last heard. */
class Typists {
  until = new Map();
  set(keys, on, lasts) {
    for (const k of keys.filter(Boolean)) on ? this.until.set(k.toLowerCase(), Date.now() + lasts) : this.until.delete(k.toLowerCase());
  }
  has(key) {
    return this.until.get(key.toLowerCase()) > Date.now();
  }
  /** Whether one of someone’s service IDs is this person: Signal’s ID is inside Beeper’s. */
  within(id) {
    return [...this.until].some(([k, until]) => until > Date.now() && k.length === 36 && id.toLowerCase().includes(k));
  }
}

class SignalTyping {
  constructor({ command, dir }, log) {
    Object.assign(this, { command, dir, log, ready: false, typists: new Typists(), waiting: new Map(), n: 0, failures: 0 });
    this.start();
  }

  start() {
    const began = Date.now();
    const p = spawn(this.command, ['--data-dir', this.dir, '--output', 'json', 'jsonRpc', '--ignore-attachments', '--ignore-stories', '--ignore-avatars', '--ignore-stickers'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = p;
    createInterface({ input: p.stdout }).on('line', (line) => this.line(line));
    p.stdin.on('error', () => {});
    let over = false;
    const end = (why) => {
      if (over) return;
      over = true;
      this.ready = false;
      for (const w of this.waiting.values()) w(null);
      this.waiting.clear();
      this.failures = Date.now() - began > 60_000 ? 0 : this.failures + 1;
      const pause = RETRY[Math.min(this.failures, RETRY.length - 1)];
      this.log(`Signal typing stopped (${why}). Trying again in ${pause / 1000}s.`);
      this.timer = setTimeout(() => this.start(), pause);
    };
    p.on('error', (e) => end(e.code ?? 'error'));
    p.on('exit', (code) => end(`exit ${code}`));
    this.ask('listAccounts').then((r) => {
      const a = Array.isArray(r) && r[0];
      this.account = a && (a.number ?? a.aci);
      this.ready = !!this.account;
      if (this.ready) this.log('Signal typing is on.');
      else if (r) this.log('Signal typing: no account is linked. Turn it on again in Settings.');
    });
  }

  line(line) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id != null) return this.waiting.get(String(m.id))?.(m.error ? null : (m.result ?? {}));
    const e = m.method === 'receive' && (m.params?.envelope ?? m.params?.result?.envelope);
    if (!e) return;
    const who = [e.sourceNumber, e.sourceUuid];
    // Groups are left out: Signal’s ID for one can’t be matched to Beeper’s.
    if (e.typingMessage && !e.typingMessage.groupId) this.typists.set(who, e.typingMessage.action === 'STARTED', 15_000);
    else if (e.dataMessage) this.typists.set(who, false); // they’ve sent it
  }

  ask(method, params) {
    const id = String(++this.n);
    return new Promise((resolve) => {
      const done = (r) => (clearTimeout(timer), this.waiting.delete(id), resolve(r));
      const timer = setTimeout(() => done(null), 15_000);
      this.waiting.set(id, done);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async show(address, on) {
    if (this.ready) await this.ask('sendTyping', { account: this.account, recipient: [address], ...(on ? {} : { stop: true }) });
  }

  stop() {
    clearTimeout(this.timer);
    this.child?.removeAllListeners('exit');
    this.child?.kill();
  }
}

class MessagesTyping {
  constructor({ url, password }, log) {
    Object.assign(this, { url, password, log, ready: false, typists: new Typists(), guids: new Map(), failures: 0 });
    this.start();
  }

  link(path) {
    const u = new URL(path, this.url);
    u.searchParams.set('password', this.password);
    return u;
  }

  /** BlueBubbles sends events over Socket.IO, of which this speaks the few words needed. */
  start() {
    const began = Date.now();
    const u = this.link('/socket.io/?EIO=4&transport=websocket');
    u.protocol = u.protocol.replace('http', 'ws');
    const ws = new WebSocket(u);
    this.ws = ws;
    let quiet;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(quiet);
      ws.close();
      this.ready = false;
      this.failures = Date.now() - began > 60_000 ? 0 : this.failures + 1;
      const pause = RETRY[Math.min(this.failures, RETRY.length - 1)];
      this.log(`iMessage typing: BlueBubbles isn’t answering. Trying again in ${pause / 1000}s.`);
      this.timer = setTimeout(() => this.start(), pause);
    };
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(end, 60_000);
    };
    heard();
    ws.onmessage = async ({ data }) => {
      heard();
      if (typeof data !== 'string') return;
      if (data[0] === '0') return ws.send('40');
      if (data === '2') {
        ws.send('3');
        // Its Private API can come up later than the server does.
        if (!this.ready) this.ready = await this.able();
        return;
      }
      if (data.startsWith('40')) {
        this.ready = await this.able();
        return this.log(this.ready ? 'iMessage typing is on.' : 'iMessage typing: BlueBubbles is running, but its Private API isn’t connected.');
      }
      if (!data.startsWith('42')) return;
      let name, body;
      try {
        [name, body] = JSON.parse(data.slice(2));
      } catch {
        return;
      }
      if (name !== 'typing-indicator') return;
      this.ready = true;
      // “iMessage;-;+15035550142”. A group has “;+;” and is left out.
      const address = /^[^;]+;-;(.+)$/.exec(body?.guid ?? '')?.[1];
      if (!address) return;
      this.guids.set(address.toLowerCase(), body.guid);
      this.typists.set([address], !!body.display, 60_000);
    };
    ws.onclose = end;
    ws.onerror = end;
  }

  async able() {
    try {
      const r = await fetch(this.link('/api/v1/server/info'), { signal: AbortSignal.timeout(10_000) });
      const d = (await r.json()).data;
      return !!(d?.private_api && d?.helper_connected);
    } catch {
      return false;
    }
  }

  async show(address, on) {
    if (!this.ready) return;
    const key = address.toLowerCase();
    // Newer versions of macOS call the same chat “any”.
    for (const guid of new Set([this.guids.get(key), `iMessage;-;${address}`, `any;-;${address}`].filter(Boolean))) {
      const r = await fetch(this.link(`/api/v1/chat/${encodeURIComponent(guid)}/typing`), { method: on ? 'POST' : 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (r?.ok) return void this.guids.set(key, guid);
    }
  }

  stop() {
    clearTimeout(this.timer);
    this.ws.onclose = this.ws.onerror = null;
    this.ws.close();
  }
}

export class Typing {
  constructor({ signal, imessage } = {}, log = () => {}) {
    this.on = { ...(signal ? { signal: new SignalTyping(signal, log) } : {}), ...(imessage ? { imessage: new MessagesTyping(imessage, log) } : {}) };
  }

  /** { signal: true, imessage: false }: which are turned on, and whether each is working. */
  status() {
    return Object.fromEntries(Object.entries(this.on).map(([k, x]) => [k, x.ready]));
  }

  /** Which services someone is typing to you on. `ids` are Beeper’s for them. */
  who({ phones, emails, ids }) {
    return Object.entries(this.on).filter(([, x]) => x.ready && ([...phones, ...emails].some((k) => x.typists.has(k)) || ids.some((id) => x.typists.within(id)))).map(([k]) => k);
  }

  async show(service, address, on) {
    if (digits(address) || address.includes('@')) await this.on[service]?.show(address, on);
  }

  stop() {
    for (const x of Object.values(this.on)) x.stop();
  }
}
