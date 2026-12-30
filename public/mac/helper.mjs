// The Ligatures helper for Mac. It keeps one connection open to Ligatures and answers a
// few requests, such as “recent messages with these numbers” and “send this”, using Beeper on
// this Mac.
// It stores no messages and logs no names, numbers or text. Installed by install.sh.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const VERSION = 1;
const PING = 25_000;
const log = (...a) => console.log(new Date().toISOString(), ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** An error worth showing in Ligatures. `unsure`: it may have been sent. */
export class HelperError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* Beeper --------------------------------------------------------------------------------------
 * Everything that knows about Beeper is in this class. To use something else, replace it with
 * one that has the same history(), group() and send(). */

const phoneKey = (s) => {
  const m = /\+\d{7,15}(?!\d)/.exec(String(s ?? '').replace(/[\s().-]/g, ''));
  return m ? m[0] : '';
};
const emailKey = (s) => /^(?:imessage[:_]|mailto:)?([\w.+'-]+@[\w-]+(?:\.[\w-]+)+)$/i.exec(String(s ?? ''))?.[1]?.toLowerCase() ?? '';

const NAMES = { signal: 'Signal', imessage: 'Messages' };
const PAGE_CHATS = 60; // at most this many pages of conversations
const SHOW_GROUPS = 10; // on each contact, the most recent
const FRESH = 10_000;
const REBUILD = 6 * 3600_000;

export class Beeper {
  constructor({ url = 'http://localhost:23373', token }) {
    this.url = url;
    this.token = token;
    this.chats = new Map(); // ID → { id, service, accountId, group, name, count, people, keys, last, readOnly }
    this.built = 0;
    this.checked = 0;
    this.found = new Map(); // `${account} ${phone}` → { user, until }
    this.latest = new Map(); // group ID → { last, item }: its row, until something new is said
    this.sends = new Map(); // requestId → promise
  }

  async call(path, { method = 'GET', query, body, timeout = 15_000 } = {}) {
    const url = new URL(path, this.url);
    for (const [k, v] of Object.entries(query ?? {})) if (v != null) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      if (e.name === 'TimeoutError') throw new HelperError('slow', 'Beeper took too long to answer on your Mac.');
      throw new HelperError('beeper_closed', 'Beeper isn’t open on your Mac.');
    }
    if (res.status === 401 || res.status === 403) throw new HelperError('beeper_auth', 'Beeper turned Ligatures away. Connect your Mac again with a new Beeper token.');
    if (!res.ok) {
      const e = new HelperError('beeper_error', `Beeper couldn’t do that (error ${res.status}).`);
      e.status = res.status;
      throw e;
    }
    return res.json();
  }

  async accounts() {
    const r = await this.call('/v1/accounts');
    return (Array.isArray(r) ? r : (r.items ?? [])).flatMap((a) => {
      const says = `${a.bridge?.type ?? ''} ${a.bridge?.id ?? ''} ${a.accountID} ${a.network ?? ''}`.toLowerCase();
      const service = says.includes('imessage') ? 'imessage' : says.includes('signal') ? 'signal' : null;
      return service ? [{ id: a.accountID, service, ok: ['connected', 'backfilling'].includes(a.status) }] : [];
    });
  }

  keep(chat, accounts) {
    const account = accounts.find((a) => a.id === chat.accountID);
    // A merged chat repeats what its member chats already have.
    if (!account || !['single', 'group'].includes(chat.type) || chat.merge) return;
    const people = (chat.participants?.items ?? []).filter((p) => !p.isSelf);
    const keys = new Set();
    for (const p of people) {
      for (const s of [p.phoneNumber, p.username, p.id]) if (phoneKey(s)) keys.add(phoneKey(s));
      for (const s of [p.email, p.username, p.id]) if (emailKey(s)) keys.add(emailKey(s));
    }
    this.chats.set(chat.id, {
      id: chat.id, service: account.service, accountId: account.id, group: chat.type === 'group', name: chat.title ?? '', count: chat.participants?.total ?? people.length, people: new Set(people.map((p) => p.id)), keys,
      last: Date.parse(chat.lastActivity ?? '') || 0, readOnly: !!chat.isReadOnly,
    });
  }

  /** Brings the list of conversations up to date: all of it now and then, otherwise just the newest. */
  async refresh(accounts) {
    if (Date.now() - this.checked < FRESH) return;
    const all = Date.now() - this.built > REBUILD;
    const before = new Map(this.chats);
    if (all) this.chats.clear();
    const large = [];
    let cursor;
    for (let i = 0; i < (all ? PAGE_CHATS : 1); i++) {
      const r = await this.call('/v1/chats', { query: { limit: 200, cursor, direction: cursor && 'before' } });
      for (const c of r.items ?? []) {
        this.keep(c, accounts);
        const now = this.chats.get(c.id);
        if (!now?.group || !c.participants?.hasMore) continue;
        // Lists only name 20 people in a group. Ask for the rest, unless nobody’s come or gone.
        const known = before.get(c.id);
        if (known?.count === now.count && known.people.size > now.people.size) Object.assign(now, { people: known.people, keys: known.keys });
        else large.push(c.id);
      }
      if (!r.hasMore || !r.oldestCursor || r.oldestCursor === cursor) break;
      cursor = r.oldestCursor;
    }
    for (const id of large) {
      const chat = await this.call(`/v1/chats/${encodeURIComponent(id)}`, { query: { maxParticipantCount: -1 } }).catch(() => null);
      if (chat) this.keep(chat, accounts);
    }
    this.checked = Date.now();
    if (all) this.built = this.checked;
  }

  /** The person behind a number on a service, or null. Signal often hides numbers in chats. */
  async lookup(account, phone) {
    const key = `${account.id} ${phone}`;
    const hit = this.found.get(key);
    if (hit && hit.until > Date.now()) return hit.user;
    let user = null;
    try {
      const r = await this.call(`/v1/accounts/${encodeURIComponent(account.id)}/contacts`, { query: { query: phone } });
      // Only someone who plainly has this number: a near match could be the wrong person.
      user = (r.items ?? []).find((u) => !u.isSelf && [u.phoneNumber, u.username, u.id].some((s) => phoneKey(s) === phone)) ?? null;
    } catch (e) {
      if (e.code !== 'beeper_error') throw e;
    }
    this.found.set(key, { user, until: Date.now() + (user ? 24 : 1) * 3600_000 });
    return user;
  }

  /** Someone’s conversations, the groups they’re in, and where a new message could go. */
  async match({ phones, emails }) {
    const accounts = await this.accounts();
    await this.refresh(accounts);
    const mine = new Set([...phones, ...emails]);
    const signal = [];
    await Promise.all(
      accounts.filter((a) => a.service === 'signal' && a.ok).flatMap((a) =>
        phones.map(async (phone) => {
          const user = await this.lookup(a, phone);
          if (user) signal.push({ account: a, phone, user });
        }),
      ),
    );
    const everything = [...this.chats.values()]
      .map((c) => {
        const address = [...c.keys].find((k) => mine.has(k)) ?? signal.find((s) => s.account.id === c.accountId && c.people.has(s.user.id))?.phone;
        return address && { ...c, address };
      })
      .filter(Boolean)
      .sort((a, b) => b.last - a.last);
    const chats = everything.filter((c) => !c.group);
    const groups = everything.filter((c) => c.group);

    const targets = chats
      .filter((c) => !c.readOnly && accounts.find((a) => a.id === c.accountId)?.ok)
      .map((c) => ({ id: `chat ${c.id}`, service: c.service, address: c.address, existing: true, chat: c }));
    const has = (service, address) => targets.some((t) => t.service === service && t.address === address);
    for (const s of signal) if (!s.user.cannotMessage && !has('signal', s.phone)) targets.push({ id: `new ${s.account.id} ${s.phone}`, service: 'signal', address: s.phone, existing: false, account: s.account, user: s.user });
    for (const a of accounts.filter((x) => x.service === 'imessage' && x.ok)) {
      for (const phone of phones) if (!has('imessage', phone)) targets.push({ id: `new ${a.id} ${phone}`, service: 'imessage', address: phone, existing: false, account: a });
    }
    return { accounts, chats, groups, targets };
  }

  /** What’s worth showing: not reactions, deleted messages or the service’s own notes. */
  real(items) {
    return (items ?? []).filter((m) => !m.isDeleted && !m.isHidden && !['REACTION', 'NOTICE'].includes(m.type) && (m.text || m.attachments?.length || m.type === 'LOCATION'));
  }

  /** A group’s row on a contact: your latest message there, or theirs if you haven’t said anything lately. */
  async groupRow(chat) {
    const hit = this.latest.get(chat.id);
    if (hit && hit.last === chat.last) return hit.row;
    const r = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages`);
    const list = this.real(r.items).map((m) => this.message(m, chat)).sort((a, b) => b.at - a.at);
    const m = list.find((x) => x.direction === 'out') ?? list[0];
    const row = m ? { id: chat.id, service: chat.service, name: chat.name, count: chat.count, message: m } : null;
    // One still on its way will change without anything new being said.
    if (m?.status !== 'sending') this.latest.set(chat.id, { last: chat.last, row });
    return row;
  }

  // { phones, emails, group } → { messages }: the latest in a group they’re in
  async group({ phones, emails, group: id }) {
    const { groups } = await this.match({ phones, emails });
    const chat = groups.find((g) => g.id === id);
    if (!chat) throw new HelperError('gone', 'They’re not in that group any more.');
    const r = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages`);
    return { messages: this.real(r.items).map((m) => this.message(m, chat)).sort((a, b) => b.at - a.at) };
  }

  message(m, chat) {
    const kinds = (m.attachments ?? []).map((a) => (a.isVoiceNote ? 'voice message' : a.isSticker ? 'sticker' : a.isGif ? 'GIF' : { img: 'photo', video: 'video', audio: 'audio' }[a.type] ?? 'file'));
    if (!kinds.length && m.type === 'LOCATION') kinds.push('location');
    const s = m.sendStatus?.status;
    return {
      id: `${chat.id} ${m.id}`, service: chat.service, direction: m.isSender ? 'out' : 'in',
      ...(chat.group ? { sender: m.isSender ? '' : (m.senderName ?? '') } : { address: chat.address }),
      text: m.text ?? '', attachments: kinds, at: Date.parse(m.timestamp) || 0,
      status: !m.isSender ? null : s?.startsWith('FAIL') ? 'failed' : s === 'PENDING' ? 'sending' : 'sent',
    };
  }

  // { phones, emails, page } → { messages, groups, targets, services, next }
  // `next` holds where each conversation left off; `from` is how far back the list is complete.
  async history({ phones, emails, page }) {
    const { accounts, chats, groups, targets } = await this.match({ phones, emails });
    let cursors = null;
    if (page) {
      try {
        cursors = JSON.parse(page);
      } catch {
        throw new HelperError('bad_page', 'Bad page.');
      }
    }
    // Only this person’s conversations, whatever the page says.
    const reading = chats.filter((c) => !cursors || typeof cursors[c.id] === 'string').slice(0, 8);
    // One group that can’t be read shouldn’t hide the rest.
    const rows = page ? [] : await Promise.all(groups.slice(0, SHOW_GROUPS).map((g) => this.groupRow(g).catch(() => null)));
    const pages = await Promise.all(
      reading.map((c) => this.call(`/v1/chats/${encodeURIComponent(c.id)}/messages`, { query: cursors ? { cursor: cursors[c.id], direction: 'before' } : {} })),
    );
    const next = {};
    let from = 0;
    const messages = pages.flatMap((r, i) => {
      const items = r.items ?? [];
      if (r.hasMore && r.oldestCursor && items.length) {
        next[reading[i].id] = r.oldestCursor;
        from = Math.max(from, Math.min(...items.map((m) => Date.parse(m.timestamp))));
      }
      return this.real(items).map((m) => this.message(m, reading[i]));
    });
    return {
      messages: messages.sort((a, b) => b.at - a.at),
      groups: rows.filter(Boolean).sort((a, b) => b.message.at - a.message.at),
      targets: targets.map(({ id, service, address, existing }) => ({ id, service, address, existing })),
      services: ['signal', 'imessage'].map((service) => ({ service, connected: accounts.some((a) => a.service === service && a.ok) })),
      next: Object.keys(next).length ? JSON.stringify(next) : null,
      from,
    };
  }

  // { phones, emails, requestId, target, text } → { status: 'sent' | 'sending' }
  send(args) {
    // The same request twice (a retry after a lost connection, say) sends once.
    let p = this.sends.get(args.requestId);
    if (!p) {
      p = this.sendOnce(args);
      this.sends.set(args.requestId, p);
      p.catch((e) => e.code !== 'unsure' && this.sends.delete(args.requestId));
      if (this.sends.size > 500) this.sends.delete(this.sends.keys().next().value);
    }
    return p;
  }

  async sendOnce({ phones, emails, target: id, text }) {
    const { targets, accounts } = await this.match({ phones, emails });
    const target = targets.find((t) => t.id === id);
    if (!target) throw new HelperError('gone', 'That conversation isn’t available any more. Open the contact again. Nothing was sent.');
    let chatId = target.chat?.id;
    if (!chatId) {
      const chat = await this.call('/v1/chats/start', {
        method: 'POST', timeout: 30_000,
        body: { accountID: target.account.id, user: target.user ? { id: target.user.id, phoneNumber: target.address } : { phoneNumber: target.address } },
      });
      const people = (chat.participants?.items ?? []).filter((p) => !p.isSelf);
      const right = people.length === 1 && (people[0].id === target.user?.id || [people[0].phoneNumber, people[0].username, people[0].id].some((s) => phoneKey(s) === target.address));
      if (!chat.id || chat.type !== 'single' || !right) throw new HelperError('wrong_chat', `${NAMES[target.service]} didn’t open a conversation with that number. Nothing was sent.`);
      chatId = chat.id;
      this.keep(chat, accounts);
    }
    let sent;
    try {
      sent = await this.call(`/v1/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: { text }, timeout: 30_000 });
    } catch (e) {
      if (e.code === 'slow' || e.code === 'beeper_closed' || e.status >= 500) throw new HelperError('unsure', 'Beeper didn’t confirm this was sent. Check the conversation before sending it again.');
      throw e;
    }
    this.checked = 0;
    // Give it a few seconds to go out, so a failure shows up here and not later.
    for (let i = 0; i < 8; i++) {
      await wait(1000);
      const m = await this.call(`/v1/chats/${encodeURIComponent(sent.chatID ?? chatId)}/messages/${encodeURIComponent(sent.pendingMessageID)}`).catch(() => null);
      const status = m?.sendStatus?.status;
      if (status?.startsWith('FAIL')) throw new HelperError('failed', m.sendStatus.message ? `Not sent: ${m.sendStatus.message}` : `${NAMES[target.service]} couldn’t send this.`);
      if (status === 'SUCCESS' || (m && !m.sendStatus && m.id !== sent.pendingMessageID)) return { status: 'sent' };
    }
    return { status: 'sending' };
  }
}

/* The connection to Ligatures ------------------------------------------------------------- */

export async function run({ site, token, beeper }) {
  const app = new Beeper(beeper);
  const ops = { history: (a) => app.history(a), group: (a) => app.group(a), send: (a) => app.send(a) };
  let pause = 1000;
  for (;;) {
    const began = Date.now();
    const why = await connect(site, token, ops);
    if (Date.now() - began > 60_000) pause = 1000;
    if (why === 'refused') {
      log('Ligatures no longer knows this Mac. Connect it again in Settings. Checking again in 10 minutes.');
      await wait(600_000);
      continue;
    }
    log(`Disconnected (${why}). Trying again in ${Math.round(pause / 1000)}s.`);
    await wait(pause);
    pause = Math.min(pause * 2, 60_000);
  }
}

function connect(site, token, ops) {
  return new Promise((resolve) => {
    const url = `${site.replace(/^http/, 'ws')}/api/mac/connect`;
    const headers = { authorization: `Bearer ${token}` };
    const ws = new WebSocket(url, { headers });
    let ping;
    let heard = Date.now();
    let opened = false;
    let over = false;
    const end = async (why) => {
      if (over) return;
      over = true;
      clearInterval(ping);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      if (!opened) {
        // A failed handshake doesn’t say why; ask.
        const r = await fetch(`${site}/api/mac/connect`, { headers }).catch(() => null);
        if (r?.status === 401) why = 'refused';
      }
      resolve(why);
    };
    const opening = setTimeout(() => end('no answer'), 20_000);
    ws.onopen = () => {
      clearTimeout(opening);
      opened = true;
      heard = Date.now();
      log(`Connected (version ${VERSION}).`);
      ping = setInterval(() => {
        // After the Mac sleeps, the old connection looks open but is dead.
        if (Date.now() - heard > PING * 2.5) return end('went quiet');
        ws.send('ping');
      }, PING);
    };
    ws.onmessage = async ({ data }) => {
      heard = Date.now();
      if (data === 'pong') return;
      let m;
      try {
        m = JSON.parse(data);
      } catch {
        return;
      }
      let reply;
      try {
        if (!Object.hasOwn(ops, m.op)) throw new HelperError('update', 'The helper on your Mac is out of date. Connect it again.');
        reply = { id: m.id, ok: true, result: await ops[m.op](m.args) };
      } catch (e) {
        const known = e instanceof HelperError;
        log(`${m.op} failed: ${known ? e.code : e.name}`);
        reply = { id: m.id, ok: false, code: known ? e.code : 'mac_error', error: known ? e.message : 'Something went wrong on your Mac.' };
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
    };
    ws.onclose = (e) => (clearTimeout(opening), end(e.reason || `closed ${e.code}`));
    ws.onerror = () => (clearTimeout(opening), end('connection failed'));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  // `check` is used by the installer: is Beeper open, and which services does it have?
  if (process.argv[3] === 'check') {
    try {
      const on = (await new Beeper(config.beeper).accounts()).filter((a) => a.ok).map((a) => a.service);
      console.log(`  Signal: ${on.includes('signal') ? 'connected' : 'not connected in Beeper yet'}`);
      console.log(`  iMessage and texts: ${on.includes('imessage') ? 'connected' : 'not connected in Beeper yet'}`);
    } catch (e) {
      console.error(`  ${e.message}`);
      process.exit(1);
    }
  } else run(config);
}
