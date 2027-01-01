// The Ligatures helper for Mac. It keeps one connection open to Ligatures and answers a
// few requests, such as “recent messages with these numbers” and “send this”, using Beeper on
// this Mac.
// It stores no messages and logs no names, numbers or text. Installed by install.sh.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = 5; // raise HELPER_VERSION in lib/mac.ts with this
const PING = 25_000;
const FILE_MAX = 40 * 1024 * 1024;
const PIECE = 512 * 1024; // files travel in pieces this big, each after its request’s ID
const log = (...a) => console.log(new Date().toISOString(), ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** An error worth showing in Ligatures. `unsure`: it may have been sent. */
export class HelperError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Beeper’s own ID for someone, as in @signal_…:beeper.local. */
const RAW_ID = /@[a-z]+_[\w.=+/-]+:[\w.-]*\w/gi;
/** A name, unless it’s really an ID. */
const realName = (s) => (!s || /^@[^\s:]+:\S+$/.test(s) || /^(signal|imessage)[_:]/i.test(s) || /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s) ? '' : s);

/* Beeper --------------------------------------------------------------------------------------
 * Everything that knows about Beeper is in this class. To use something else, replace it with
 * one that has the same inbox(), search(), start(), history(), group(), photo(), file(), upload(),
 * send(), change() and read(). */

const phoneKey = (s) => {
  const m = /\+\d{7,15}(?!\d)/.exec(String(s ?? '').replace(/[\s().-]/g, ''));
  return m ? m[0] : '';
};
const emailKey = (s) => /^(?:imessage[:_]|mailto:)?([\w.+'-]+@[\w-]+(?:\.[\w-]+)+)$/i.exec(String(s ?? ''))?.[1]?.toLowerCase() ?? '';

const NAMES = { signal: 'Signal', imessage: 'Messages' };
const PAGE_CHATS = 60; // at most this many pages of conversations
const SHOW_GROUPS = 10; // on each contact, the most recent
const INBOX = 40; // conversations at a time
// iMessage’s own names for its reactions.
const TAPBACKS = { heart: '❤️', like: '👍', dislike: '👎', laugh: '😂', emphasize: '‼️', question: '❓' };
// How long after sending you can edit or unsend, in seconds, when Beeper doesn’t say.
const AGES = { signal: { edit: 86_400, unsend: 86_400 }, imessage: { edit: 900, unsend: 120 } };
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
    this.names = new Map(); // Signal account → { phones: Map(person ID → number), named: Map(person ID → name), until }
    this.latest = new Map(); // group ID → { last, item }: its row, until something new is said
    this.quotes = new Map(); // message ID → what a reply to it shows
    this.uploads = new Map(); // our ID → { id, type, duration, until }: photos and files waiting to be sent
    this.sends = new Map(); // requestId → promise
    this.tools = null; // Beeper’s tools for assistants: { session, save, until }
  }

  async call(path, { method = 'GET', query, body, timeout = 15_000, raw = false, headers = {} } = {}) {
    const url = new URL(path, this.url);
    for (const [k, v] of Object.entries(query ?? {})) if (v != null) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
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
    return raw ? res : res.json();
  }

  async accounts() {
    const r = await this.call('/v1/accounts');
    return (Array.isArray(r) ? r : (r.items ?? [])).flatMap((a) => {
      const says = `${a.bridge?.type ?? ''} ${a.bridge?.id ?? ''} ${a.accountID} ${a.network ?? ''}`.toLowerCase();
      const service = says.includes('imessage') ? 'imessage' : says.includes('signal') ? 'signal' : null;
      return service ? [{ id: a.accountID, service, me: a.user?.id, ok: ['connected', 'backfilling'].includes(a.status) }] : [];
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
    const named = new Map(people.filter((p) => realName(p.fullName)).map((p) => [p.id, p.fullName]));
    this.chats.set(chat.id, {
      id: chat.id, service: account.service, accountId: account.id, group: chat.type === 'group', name: realName(chat.title), count: chat.participants?.total ?? people.length, people: new Set(people.map((p) => p.id)), named, keys,
      last: Date.parse(chat.lastActivity ?? '') || 0, readOnly: !!chat.isReadOnly,
      me: (chat.participants?.items ?? []).find((p) => p.isSelf)?.id ?? account.me, can: chat.capabilities ?? {}, expires: chat.messageExpirySeconds ?? 0,
      unread: chat.unreadCount || (chat.isMarkedUnread ? 1 : 0), preview: chat.preview ?? null,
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
        if (known?.count === now.count && known.people.size > now.people.size) Object.assign(now, { people: known.people, named: new Map([...known.named, ...now.named]), keys: known.keys });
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

  /** Who sent a message. Beeper sometimes gives only its own ID for them, which is never shown: '' if that’s all there is. */
  sender(m, chat) {
    if (m.isSender) return '';
    return realName(m.senderName) || this.nameOf(m.senderID, chat) || this.nameOf(m.senderName, chat);
  }

  nameOf(id, chat) {
    const all = this.names.get(chat.accountId);
    return (id && (chat.named?.get(id) || all?.named.get(id) || all?.phones.get(id) || phoneKey(id))) || '';
  }

  /** A mention can come as an ID too. What you wrote yourself stays as it is, since you may edit it. */
  words(m, chat) {
    const text = m.text ?? '';
    return m.isSender ? text : text.replace(RAW_ID, (id) => `@${this.nameOf(id, chat) || 'someone'}`);
  }

  /** Gets names ready for messages from people the conversation itself doesn’t name, such as those who’ve left. */
  async learn(items, chat) {
    if (chat.group && chat.service === 'signal' && this.real(items).some((m) => !m.isSender && !this.sender(m, chat))) await this.numbers({ id: chat.accountId });
  }

  /** Everyone Signal knows with a number, by ID, for telling whose conversation is whose. Keeps their names too. */
  async numbers(account) {
    const hit = this.names.get(account.id);
    if (hit?.until > Date.now()) return hit.phones;
    const phones = new Map();
    const named = new Map();
    let whole = true;
    try {
      let cursor;
      for (let i = 0; i < 50; i++) {
        const r = await this.call(`/v1/accounts/${encodeURIComponent(account.id)}/contacts/list`, { query: { limit: 200, cursor, direction: cursor && 'before' } });
        for (const u of r.items ?? []) {
          const phone = [u.phoneNumber, u.username, u.id].map(phoneKey).find(Boolean);
          if (phone && !u.isSelf) phones.set(u.id, phone);
          if (realName(u.fullName)) named.set(u.id, u.fullName);
        }
        if (!r.hasMore || !r.oldestCursor || r.oldestCursor === cursor) break;
        cursor = r.oldestCursor;
      }
    } catch (e) {
      if (e.code !== 'beeper_error') throw e;
      whole = false; // carry on with the numbers the conversations themselves give
    }
    this.names.set(account.id, { phones, named, until: Date.now() + (whole ? 3600_000 : 60_000) });
    return phones;
  }

  /** Tells whose conversation each one is: a function from a conversation to contact IDs. */
  async whose(people, accounts) {
    const who = new Map(); // number or address → contact IDs
    for (const [id, keys] of people) for (const k of keys) who.set(k, [...(who.get(k) ?? []), id]);
    const signal = new Map(await Promise.all(accounts.filter((a) => a.service === 'signal' && a.ok).map(async (a) => [a.id, await this.numbers(a)])));
    return (c) => {
      const keys = [...c.keys, ...[...c.people].map((id) => signal.get(c.accountId)?.get(id)).filter(Boolean)];
      return [...new Set(keys.flatMap((k) => who.get(k) ?? []))];
    };
  }

  /** How long until messages disappear, in seconds (0 for never), and what it can be. Null if it can’t be set. */
  timer({ can, expires, readOnly }) {
    if (readOnly || !can.disappearingTimer) return null;
    return { expires, allowed: can.disappearingTimer.timers?.map((ms) => ms / 1000) ?? null };
  }

  // { phones, emails, chat, seconds } → { done: true }: sets it, for everyone in the conversation
  async expire({ phones, emails, chat: id, seconds }) {
    const { chats, groups } = await this.match({ phones, emails });
    const chat = [...chats, ...groups].find((c) => c.id === id);
    if (!chat) throw new HelperError('gone', 'That conversation isn’t available any more.');
    const timer = this.timer(chat);
    if (!timer || (seconds && timer.allowed && !timer.allowed.includes(seconds))) throw new HelperError('refused', 'Disappearing messages can’t be set to that here.');
    try {
      await this.call(`/v1/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: { messageExpirySeconds: seconds || null }, timeout: 20_000 });
    } catch (e) {
      if (e.code === 'slow' || e.code === 'beeper_closed' || e.status >= 500) throw new HelperError('unsure', 'Beeper didn’t confirm that. Check the conversation on your phone.');
      if (e.code === 'beeper_error') throw new HelperError('refused', `${NAMES[chat.service]} couldn’t change that.`);
      throw e;
    }
    if (this.chats.has(id)) this.chats.get(id).expires = seconds;
    this.checked = 0;
    return { done: true };
  }

  inboxRow(c, contacts, m) {
    const message = this.message(m, c);
    return { id: c.id, service: c.service, group: c.group, name: c.group ? c.name : '', count: c.count, contacts, unread: c.unread, target: c.readOnly ? null : `chat ${c.id}`, timer: this.timer(c), message: { ...message, text: message.text.slice(0, 300) } };
  }

  // { people, q } → { chats }: messages with these words, in conversations with anyone in Ligatures,
  // the latest first. The same shape as the inbox, one row for each message.
  async search({ people, q }) {
    const accounts = await this.accounts();
    await this.refresh(accounts);
    const whose = await this.whose(people, accounts);
    const rows = [];
    let cursor;
    for (let i = 0; i < 6 && rows.length < 30; i++) {
      const r = await this.call('/v1/messages/search', { query: { query: q, limit: 20, excludeLowPriority: false, cursor, direction: cursor && 'before' }, timeout: 20_000 });
      for (const m of this.real(r.items)) {
        const c = this.chats.get(m.chatID);
        const contacts = c ? whose(c) : [];
        if (contacts.length) rows.push(this.inboxRow(c, contacts, m));
      }
      if (!r.hasMore || !r.oldestCursor || r.oldestCursor === cursor) break;
      cursor = r.oldestCursor;
    }
    return { chats: rows.sort((a, b) => b.message.at - a.message.at) };
  }

  // { people: [[contact ID, [numbers and addresses]]], before } → { chats, next, services }
  // Conversations with anyone in Ligatures, the latest first. Others’ never leave this Mac.
  async inbox({ people, before }) {
    const accounts = await this.accounts();
    await this.refresh(accounts);
    const contacts = await this.whose(people, accounts);
    const order = (a, b) => b.last - a.last || (a.id < b.id ? 1 : -1);
    const from = before && { last: Number(before.slice(0, before.indexOf(' '))), id: before.slice(before.indexOf(' ') + 1) };
    const all = [...this.chats.values()].sort(order).filter((c) => !from || order(from, c) < 0).map((c) => ({ ...c, contacts: contacts(c) })).filter((c) => c.contacts.length);
    const page = all.slice(0, INBOX);
    const rows = await Promise.all(page.map(async (c) => {
      // The list’s own preview may be a reaction or a deleted message; look further back if so.
      let [m] = this.real(c.preview ? [c.preview] : []);
      if (!m) {
        const hit = this.latest.get(`inbox ${c.id}`);
        if (hit?.last === c.last) m = hit.row;
        else {
          const r = await this.call(`/v1/chats/${encodeURIComponent(c.id)}/messages`).catch(() => null);
          m = this.real(r?.items).sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0];
          if (r) this.latest.set(`inbox ${c.id}`, { last: c.last, row: m });
        }
      }
      if (!m) return null;
      return this.inboxRow(c, c.contacts, m);
    }));
    const last = page.at(-1);
    return {
      chats: rows.filter(Boolean).sort((a, b) => b.message.at - a.message.at),
      next: all.length > page.length ? `${last.last} ${last.id}` : null,
      from: all.length > page.length ? last.last : 0,
      services: ['signal', 'imessage'].map((service) => ({ service, connected: accounts.some((a) => a.service === service && a.ok) })),
    };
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
    await this.learn(r.items, chat);
    const list = this.real(r.items).map((m) => this.message(m, chat)).sort((a, b) => b.at - a.at);
    const m = list.find((x) => x.direction === 'out') ?? list[0];
    const row = m ? { id: chat.id, service: chat.service, name: chat.name, count: chat.count, target: chat.readOnly ? null : `chat ${chat.id}`, message: m } : null;
    // One still on its way will change without anything new being said.
    if (m?.status !== 'sending') this.latest.set(chat.id, { last: chat.last, row });
    return row;
  }

  // { phones, emails, group, page } → { messages, next }: the latest in a group they’re in, or what came before
  async group({ phones, emails, group: id, page }) {
    const { groups } = await this.match({ phones, emails });
    const chat = groups.find((g) => g.id === id);
    if (!chat) throw new HelperError('gone', 'They’re not in that group any more.');
    const r = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages`, { query: page ? { cursor: page, direction: 'before' } : {} });
    return { messages: await this.messages(r.items, chat), next: r.hasMore && r.items?.length && r.oldestCursor !== page ? (r.oldestCursor ?? null) : null };
  }

  /** A page of messages, newest first, with what each reply is answering. */
  async messages(items, chat) {
    await this.learn(items, chat);
    const quote = (m) => ({ sender: this.sender(m, chat), mine: !!m.isSender, text: this.words(m, chat).slice(0, 200) || (m.attachments?.length ? this.kinds(m)[0] : '') });
    const key = (id) => `${chat.id} ${id}`;
    for (const m of items ?? []) if (m.id) this.quotes.set(key(m.id), m.isDeleted ? null : quote(m));
    const real = this.real(items);
    // A few may answer something further back.
    const missing = [...new Set(real.map((m) => m.linkedMessageID).filter((id) => id && !this.quotes.has(key(id))))].slice(0, 5);
    await Promise.all(missing.map(async (id) => {
      const m = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages/${encodeURIComponent(id)}`).catch(() => null);
      this.quotes.set(key(id), m?.id && !m.isDeleted ? quote(m) : null);
    }));
    const out = real.map((m) => ({ ...this.message(m, chat), ...(m.linkedMessageID ? { reply: this.quotes.get(key(m.linkedMessageID)) ?? { sender: '', mine: false, text: '' } } : {}) }));
    // Only a little is kept, and only in memory.
    while (this.quotes.size > 2000) this.quotes.delete(this.quotes.keys().next().value);
    return out.sort((a, b) => b.at - a.at);
  }

  kinds(m) {
    const kinds = (m.attachments ?? []).map((a) => (a.isVoiceNote ? 'voice message' : a.isSticker ? 'sticker' : a.isGif ? 'GIF' : { img: 'photo', video: 'video', audio: 'audio' }[a.type] ?? 'file'));
    if (!kinds.length && m.type === 'LOCATION') kinds.push('location');
    return kinds;
  }

  /** Splits a message’s ID back into its conversation (which must be this person’s) and its own. */
  find(id, chats) {
    const chat = chats.find((c) => String(id).startsWith(`${c.id} `));
    if (!chat) throw new HelperError('gone', 'That message isn’t available any more.');
    return { chat, messageId: id.slice(chat.id.length + 1) };
  }

  // { phones, emails, message, n } → { file: { type, bytes } }: a photo, made small enough to show
  async photo({ phones, emails, message, n }) {
    const { chats, groups } = await this.match({ phones, emails });
    const { chat, messageId } = this.find(message, [...chats, ...groups]);
    const m = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages/${encodeURIComponent(messageId)}`);
    const a = m.attachments?.[n];
    if (a?.type !== 'img') throw new HelperError('no_photo', 'That photo isn’t in the message any more.');
    return { file: await showable((await this.asset(a, 30_000, { chat, messageId, n, of: m.attachments.length })).bytes) };
  }

  /**
   * An attachment’s bytes. Beeper says where a file is in several ways: its own mxc:// or localmxc://
   * address, a file:// address, a plain path on this Mac, or (PNGs in iMessage) asset://, which hides a
   * path and which its API then refuses. Tries each until one works.
   * Beeper serves files only from its own folder, and macOS keeps Messages’ folder from us, so an
   * iMessage file comes through the tool Beeper has for saving an attachment (`saved`).
   */
  async asset(a, timeout, where) {
    const tried = [];
    const serve = async (url) => {
      const res = await this.call('/v1/assets/serve', { query: { url }, raw: true, timeout });
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length) throw new HelperError('empty', '');
      return { bytes, type: res.headers.get('content-type') };
    };
    const attempt = async (name, get) => {
      try {
        return await get();
      } catch (e) {
        if (e.code === 'slow' || e.code === 'beeper_closed') throw e; // worth trying again later
        tried.push(`${name}: ${e.status ?? e.code ?? e.name}`);
        return null;
      }
    };
    for (const from of new Set([a.id, a.srcURL].filter(Boolean))) {
      if (/^asset:\/\/[^/]*\/(hw|dt)\//.test(from)) throw new HelperError('no_photo', 'Handwritten and Digital Touch messages can’t be shown here. Open it on your phone.');
      const at = assetPath(from) ?? from;
      const url = at.startsWith('/') ? fileAddress(at) : at.startsWith('~/') ? fileAddress(join(homedir(), at.slice(2))) : at;
      const kind = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
      // An ID that isn’t an address, or something on the web: never fetched from here.
      if (!kind || kind === 'http' || kind === 'https') {
        tried.push(kind ?? 'no address');
        continue;
      }
      const got =
        (await attempt(kind, () => serve(url))) ??
        (kind === 'file' && where ? await attempt('tool', () => this.saved(a, where, serve, timeout)) : null) ??
        (kind === 'file'
          ? await attempt('disk', async () => ({ bytes: await readAttachment(fileURLToPath(url)), type: null }))
          : await attempt(`${kind} download`, async () => {
              const r = await this.call('/v1/assets/download', { method: 'POST', body: { url }, timeout });
              if (!r.srcURL) throw new HelperError('no file', '');
              return serve(r.srcURL.startsWith('/') ? fileAddress(r.srcURL) : r.srcURL);
            }));
      if (got) return got;
    }
    // Says how it failed, never which file.
    const why = tried.join(', ') || 'no address';
    log(`attachment failed: ${why}`);
    if (/tool: none/.test(why)) throw new HelperError('no_photo', `Beeper on your Mac is too old to hand over files from iMessage (${why}). Update Beeper, then try again.`);
    if (/disk: (EPERM|EACCES)/.test(why)) throw new HelperError('no_photo', `Beeper didn’t hand it over, and your Mac keeps files from Messages private (${why}).`);
    if (/disk: ENOENT/.test(why)) throw new HelperError('no_photo', `It isn’t downloaded to your Mac (${why}). Open the conversation in Messages there, then try again.`);
    throw new HelperError('no_photo', `Beeper didn’t hand it over (${why}).`);
  }

  /** One request to the tools Beeper offers assistants (MCP), which are on the same address and token as its API. */
  async tool(method, params, session, timeout = 15_000) {
    const id = randomUUID();
    const note = method.startsWith('notifications/');
    const res = await this.call('/v0/mcp', {
      method: 'POST', raw: true, timeout, body: { jsonrpc: '2.0', ...(note ? {} : { id }), method, params },
      headers: { accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-06-18' } : {}) },
    });
    if (note) return void (await res.body?.cancel());
    let reply;
    if (/event-stream/.test(res.headers.get('content-type') ?? '')) {
      // The answer may come before the stream ends, so stop as soon as it’s here.
      let text = '';
      const words = new TextDecoder();
      for await (const piece of res.body) {
        text += words.decode(piece, { stream: true }).replaceAll('\r', '');
        const events = text.split('\n\n');
        text = events.pop();
        reply = events.map((e) => JSON.parse(e.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n') || 'null')).find((e) => e?.id === id);
        if (reply) break;
      }
    } else reply = await res.json();
    if (!reply?.result) throw new HelperError('no answer', '');
    return { result: reply.result, session: res.headers.get('mcp-session-id') };
  }

  /** An attachment’s bytes, from Beeper’s own tool for saving one. */
  async saved(a, { chat, messageId, n, of }, serve, timeout) {
    if (!(this.tools?.until > Date.now())) {
      const { session } = await this.tool('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Ligatures', version: String(VERSION) } });
      await this.tool('notifications/initialized', undefined, session);
      let save;
      let cursor;
      do {
        const { result } = await this.tool('tools/list', cursor ? { cursor } : {}, session);
        save = (result.tools ?? []).find((t) => t.name === 'download_attachment');
        cursor = result.nextCursor;
      } while (!save && cursor);
      if (!save) throw new HelperError('none', '');
      this.tools = { session, save, until: Date.now() + 10 * 60_000 };
    }
    const { session, save } = this.tools;
    // Beeper doesn’t publish what the tool takes, so go by what it says it takes.
    const args = {};
    for (const [name, is] of Object.entries(save.inputSchema?.properties ?? {})) {
      const key = name.toLowerCase().replace(/[^a-z]/g, '');
      const value = key === 'chatid' ? chat.id : key === 'messageid' ? messageId : key === 'attachmentid' ? a.id : /index$/.test(key) ? n + (is.minimum === 1 ? 1 : 0) : undefined;
      if (value !== undefined) args[name] = ['number', 'integer'].includes(is.type) ? Number(value) : value;
      else if (save.inputSchema.required?.includes(name)) throw new HelperError(`needs ${key}`, '');
    }
    let result;
    try {
      ({ result } = await this.tool('tools/call', { name: save.name, arguments: args }, session, timeout));
    } catch (e) {
      this.tools = null; // Beeper may have restarted: start over next time
      throw e;
    }
    const content = result.content ?? [];
    const said = content.map((c) => c.text ?? c.uri ?? '').join('\n');
    if (result.isError) throw new HelperError(`refused${reason(said, a.fileName)}`, '');
    // In a message with several, be sure it’s this one.
    const right = (bytes, name) => of === 1 || bytes.length === a.fileSize || (!!a.fileName && name === a.fileName);
    let wrong = false;
    for (const path of paths([result.structuredContent, ...content])) {
      const bytes = (await serve(fileAddress(path)).catch(() => null))?.bytes ?? (await readAttachment(path, true).catch(() => null));
      if (bytes?.length && right(bytes, basename(path))) return { bytes, type: null };
      wrong ||= !!bytes?.length;
    }
    const shown = content.filter((c) => c.type === 'image' && c.data);
    if (a.type === 'img' && shown.length === 1 && of === 1) return { bytes: Buffer.from(shown[0].data, 'base64'), type: shown[0].mimeType };
    throw new HelperError(wrong ? 'another file' : 'no file', '');
  }

  /** For update.sh: can Beeper hand over a photo from iMessage? Says only how it went. */
  async tryPhoto() {
    const accounts = (await this.accounts()).filter((x) => x.ok && x.service === 'imessage').map((x) => x.id);
    if (!accounts.length) return 'iMessage isn’t connected in Beeper.';
    const chats = ((await this.call('/v1/chats', { query: { limit: 200 } })).items ?? []).filter((c) => accounts.includes(c.accountID));
    const serve = async () => { throw new HelperError('skipped', ''); };
    let tried = '';
    for (const chat of chats) {
      const page = (cursor) => this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages`, { query: cursor ? { cursor, direction: 'before' } : {} }).catch(() => ({ items: [] }));
      const first = await page();
      const items = [...(first.items ?? []), ...(first.hasMore && first.oldestCursor ? ((await page(first.oldestCursor)).items ?? []) : [])];
      const m = items.find((x) => !x.isDeleted && x.attachments?.length === 1 && x.attachments[0].type === 'img' && !/^asset:\/\/[^/]*\/(hw|dt)\//.test(x.attachments[0].srcURL ?? ''));
      if (!m) continue;
      try {
        await showable((await this.saved(m.attachments[0], { chat, messageId: m.id, n: 0, of: 1 }, serve, 30_000)).bytes);
        return null;
      } catch (e) {
        if (tried) return `Beeper didn’t hand them over (${tried}; ${e.status ?? e.code ?? e.name}).`;
        tried = String(e.status ?? e.code ?? e.name);
        if (tried === 'none') return 'Update Beeper on this Mac, then run this again.';
      }
    }
    return tried ? `Beeper didn’t hand one over (${tried}).` : 'No recent photos to try.';
  }

  // { phones, emails, message, n } → { file: { type, bytes } }: a voice message, video or other file
  async file({ phones, emails, message, n }) {
    const { chats, groups } = await this.match({ phones, emails });
    const { chat, messageId } = this.find(message, [...chats, ...groups]);
    const m = await this.call(`/v1/chats/${encodeURIComponent(chat.id)}/messages/${encodeURIComponent(messageId)}`);
    const a = m.attachments?.[n];
    if (!a) throw new HelperError('no_photo', 'That file isn’t in the message any more.');
    if (a.fileSize > 500 * 1024 * 1024) throw new HelperError('too_large', 'That file is too big to show here. Open it on your Mac or phone.');
    const { bytes, type: served } = await this.asset(a, 60_000, { chat, messageId, n, of: m.attachments.length });
    const type = (a.mimeType || served || 'application/octet-stream').split(';')[0].trim();
    const file = a.type === 'audio' ? await playable(bytes, type) : a.type === 'video' ? await watchable(bytes, type) : { type, bytes };
    if (file.bytes.length > FILE_MAX) throw new HelperError('too_large', 'That file is too big to show here. Open it on your Mac or phone.');
    return { file };
  }

  // { type, name, voice, duration } and the file itself → { photo }: held for 15 minutes, until it’s sent
  async upload({ type, name, voice, duration }, bytes) {
    // Browsers record voice messages as WAV; phones expect AAC.
    if (voice) ({ type, bytes } = await playable(bytes, type));
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'audio/mp4': 'm4a' }[type];
    const fileName = voice ? `Voice message.${ext ?? 'wav'}` : name || (ext ? `photo.${ext}` : 'file');
    const r = await this.call('/v1/assets/upload/base64', { method: 'POST', body: { content: bytes.toString('base64'), fileName, mimeType: type }, timeout: 60_000 });
    if (!r.uploadID) throw new HelperError('upload', 'Beeper couldn’t take that file. Nothing was sent.');
    for (const [k, u] of this.uploads) if (u.until < Date.now()) this.uploads.delete(k);
    const photo = randomUUID();
    this.uploads.set(photo, { id: r.uploadID, ...(voice ? { type: 'voice-note', duration: duration ?? r.duration } : {}), until: Date.now() + 15 * 60_000 });
    return { photo };
  }

  message(m, chat) {
    const s = m.sendStatus?.status;
    return {
      id: `${chat.id} ${m.id}`, service: chat.service, direction: m.isSender ? 'out' : 'in',
      ...(chat.group ? { sender: this.sender(m, chat) } : { address: chat.address }),
      text: this.words(m, chat), attachments: this.kinds(m),
      // Which of those can be shown.
      photos: (m.attachments ?? []).flatMap((a, i) => (a.type === 'img' ? [i] : [])),
      files: (m.attachments ?? []).flatMap((a, n) => (a.type === 'img' ? [] : [{ n, kind: a.isVoiceNote ? 'voice' : ['audio', 'video'].includes(a.type) ? a.type : 'file', name: a.fileName ?? '', size: a.fileSize ?? 0, duration: a.duration ?? 0 }])), at: Date.parse(m.timestamp) || 0,
      ...this.extras(m, chat),
      status: !m.isSender ? null : s?.startsWith('FAIL') ? 'failed' : s === 'PENDING' ? 'sending' : 'sent',
    };
  }

  /** Reactions, whether it’s been edited or read, and what you can still do to it. */
  extras(m, chat) {
    const reactions = new Map();
    for (const r of m.reactions ?? []) {
      const emoji = TAPBACKS[r.reactionKey] ?? r.reactionKey;
      const x = reactions.get(emoji) ?? { emoji, count: 0, mine: false };
      x.count++;
      if (chat.me && r.participantID === chat.me) x.mine = true;
      reactions.set(emoji, x);
    }
    const { can } = chat;
    const works = (level) => level == null || level > 0;
    const until = (level, age, otherwise) => (m.isSender && works(level) ? Date.parse(m.timestamp) + (age ?? otherwise) * 1000 : 0);
    const age = AGES[chat.service];
    return {
      reactions: [...reactions.values()], edited: !!m.editedTimestamp,
      // A group’s receipts name each person; anyone else having read it counts.
      seen: !!m.isSender && (m.seen && typeof m.seen === 'object' ? Object.entries(m.seen).some(([id, v]) => v && id !== chat.me) : !!m.seen),
      can: chat.readOnly ? {} : {
        reply: works(can.reply), react: works(can.reaction), ...(can.allowedReactions ? { emoji: can.allowedReactions } : {}),
        editUntil: m.text && !m.attachments?.length ? until(can.edit, can.editMaxAge, age.edit) : 0, unsendUntil: until(can.delete, can.deleteMaxAge, age.unsend),
      },
    };
  }

  // { phones, emails, message, action: 'react' | 'unreact' | 'edit' | 'unsend', emoji, text } → { done: true }
  async change({ phones, emails, message, action, emoji, text }) {
    const { chats, groups } = await this.match({ phones, emails });
    const { chat, messageId } = this.find(message, [...chats, ...groups]);
    const path = `/v1/chats/${encodeURIComponent(chat.id)}/messages/${encodeURIComponent(messageId)}`;
    const m = await this.call(path);
    if (!m.id || m.isDeleted) throw new HelperError('gone', 'That message isn’t available any more.');
    const { can } = this.extras(m, chat);
    const late = { edit: 'can’t be edited any more', unsend: 'can’t be unsent any more' };
    if ((action === 'edit' && !(can.editUntil > Date.now())) || (action === 'unsend' && !(can.unsendUntil > Date.now()))) throw new HelperError('too_late', `That message ${late[action]}.`);
    const timeout = 20_000;
    try {
      if (action === 'react') await this.call(`${path}/reactions`, { method: 'POST', body: { reactionKey: emoji }, timeout });
      else if (action === 'unreact') {
        const mine = (m.reactions ?? []).find((r) => r.participantID === chat.me && (TAPBACKS[r.reactionKey] ?? r.reactionKey) === emoji);
        if (mine) await this.call(`${path}/reactions/${encodeURIComponent(mine.reactionKey)}`, { method: 'DELETE', timeout });
      } else if (action === 'edit') await this.call(path, { method: 'PUT', body: { text }, timeout });
      else if (action === 'unsend') await this.call(path, { method: 'DELETE', query: { forEveryone: true }, timeout });
    } catch (e) {
      if (e.code === 'slow' || e.code === 'beeper_closed' || e.status >= 500) throw new HelperError('unsure', 'Beeper didn’t confirm that. Check the conversation.');
      if (e.code === 'beeper_error') throw new HelperError('refused', chat.service === 'signal' ? 'Signal couldn’t do that.' : 'Messages couldn’t do that. It works with iMessage, but often not with texts to Android.');
      throw e;
    }
    this.latest.clear();
    this.quotes.delete(`${chat.id} ${messageId}`);
    this.checked = 0;
    await wait(500); // so the next look shows it
    return { done: true };
  }

  // { phones, emails, target, on } → { typing: ['signal'] }: who’s typing to you, after showing whether you are
  async typing({ phones, emails, target: id, on }) {
    if (!this.extra) return { typing: [] };
    const { chats, targets } = await this.match({ phones, emails });
    if (id) {
      const t = targets.find((x) => x.id === id && x.existing);
      if (t) await this.extra.show(t.service, t.address, !!on);
    }
    return { typing: this.extra.who({ phones, emails, ids: chats.flatMap((c) => [...c.people]) }) };
  }

  // { phones, emails, chat, unread } → { done: true }: marks a conversation read, as opening it in Messages
  // would, or unread, to come back to
  async read({ phones, emails, chat: id, unread }) {
    const { chats, groups } = await this.match({ phones, emails });
    const chat = [...chats, ...groups].find((c) => c.id === id);
    if (!chat) throw new HelperError('gone', 'That conversation isn’t available any more.');
    if (unread || chat.unread) await this.call(`/v1/chats/${encodeURIComponent(id)}/${unread ? 'unread' : 'read'}`, { method: 'POST', body: {} });
    if (this.chats.has(id)) this.chats.get(id).unread = unread ? Math.max(1, chat.unread) : 0;
    return { done: true };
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
    const rows = page ? [] : await Promise.all(groups.slice(0, SHOW_GROUPS).map((g) => this.groupRow(g).then((r) => r && { ...r, timer: this.timer(g) }).catch(() => null)));
    const pages = await Promise.all(
      reading.map((c) => this.call(`/v1/chats/${encodeURIComponent(c.id)}/messages`, { query: cursors ? { cursor: cursors[c.id], direction: 'before' } : {} })),
    );
    const next = {};
    let from = 0;
    const messages = (await Promise.all(pages.map((r, i) => {
      const items = r.items ?? [];
      if (r.hasMore && r.oldestCursor && items.length) {
        next[reading[i].id] = r.oldestCursor;
        from = Math.max(from, Math.min(...items.map((m) => Date.parse(m.timestamp))));
      }
      return this.messages(items, reading[i]);
    }))).flat();
    return {
      messages: messages.sort((a, b) => b.at - a.at),
      groups: rows.filter(Boolean).sort((a, b) => b.message.at - a.message.at),
      targets: targets.map(({ id, service, address, existing, chat }) => ({ id, service, address, existing, timer: chat ? this.timer(chat) : null })),
      services: ['signal', 'imessage'].map((service) => ({ service, connected: accounts.some((a) => a.service === service && a.ok) })),
      next: Object.keys(next).length ? JSON.stringify(next) : null,
      typing: this.extra?.status() ?? {}, // which services can show it, if any
      from,
    };
  }

  // { phones, emails, requestId, target, text, photo, replyTo } → { status: 'sent' | 'sending' }
  send(args) {
    return this.once(args.requestId, () => this.sendOnce(args));
  }

  /** The same request twice (a retry after a lost connection, say) is only done once. */
  once(id, work) {
    let p = this.sends.get(id);
    if (!p) {
      p = work();
      this.sends.set(id, p);
      p.catch((e) => e.code !== 'unsure' && this.sends.delete(id));
      if (this.sends.size > 500) this.sends.delete(this.sends.keys().next().value);
    }
    return p;
  }

  async sendOnce({ phones, emails, target: id, text, photo, replyTo }) {
    const { targets, groups, accounts } = await this.match({ phones, emails });
    const group = groups.find((g) => id === `chat ${g.id}` && !g.readOnly);
    const target = targets.find((t) => t.id === id) ?? (group && { service: group.service, chat: group });
    if (!target) throw new HelperError('gone', 'That conversation isn’t available any more. Open the contact again. Nothing was sent.');
    // Check everything before anything goes out.
    const upload = photo && this.uploads.get(photo);
    if (photo && !(upload?.until > Date.now())) throw new HelperError('photo_gone', 'What you attached needs adding again. Nothing was sent.');
    const answering = replyTo && this.find(replyTo, target.chat ? [target.chat] : []).messageId;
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
    const done = await this.deliver(chatId, target.service, { ...(text ? { text } : {}), ...(upload ? { attachment: { uploadID: upload.id, ...(upload.type ? { type: upload.type, ...(upload.duration ? { duration: upload.duration } : {}) } : {}) } } : {}), ...(answering ? { replyToMessageID: answering } : {}) });
    if (photo) this.uploads.delete(photo);
    return done;
  }

  async deliver(chatId, service, message) {
    let sent;
    try {
      sent = await this.call(`/v1/chats/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: message, timeout: 30_000 });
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
      if (status?.startsWith('FAIL')) throw new HelperError('failed', m.sendStatus.message ? `Not sent: ${m.sendStatus.message}` : `${NAMES[service]} couldn’t send this.`);
      if (status === 'SUCCESS' || (m && !m.sendStatus && m.id !== sent.pendingMessageID)) return { status: 'sent' };
    }
    return { status: 'sending' };
  }

  // { requestId, service, people: [{ name, phone }], title, text } → { status, chat }: a new group, and
  // the first message to it
  start(args) {
    return this.once(args.requestId, () => this.startGroup(args));
  }

  async startGroup({ service, people, title, text }) {
    const accounts = await this.accounts();
    await this.refresh(accounts);
    const account = accounts.find((a) => a.service === service && a.ok);
    if (!account) throw new HelperError('gone', `${NAMES[service] ?? 'That'} isn’t connected in Beeper. Nothing was sent.`);
    const ids = await Promise.all(people.map(async ({ phone }) => {
      const known = [...this.chats.values()].find((c) => !c.group && c.accountId === account.id && c.people.size === 1 && c.keys.has(phone));
      const user = known ? { id: [...known.people][0] } : await this.lookup(account, phone);
      if (user && !user.cannotMessage) return user.id;
      return service === 'imessage' ? phone : null; // texts reach any number
    }));
    const missing = people.filter((_, i) => !ids[i]).map((p) => p.name);
    if (missing.length) throw new HelperError('not_there', `${missing.join(', ')} can’t be found on ${NAMES[service]}. Nothing was sent.`);
    if (new Set(ids).size !== ids.length) throw new HelperError('twice', 'Two of those people have the same number. Nothing was sent.');
    let chat;
    try {
      // The message goes separately, once it’s clear this is a group with exactly these people.
      chat = await this.call('/v1/chats', { method: 'POST', timeout: 30_000, body: { accountID: account.id, participantIDs: ids, type: 'group', ...(title ? { title } : {}) } });
    } catch (e) {
      if (e.code === 'beeper_error' && !(e.status >= 500)) throw new HelperError('no_group', `Beeper couldn’t start a ${NAMES[service]} group. Start it on your phone, and it will show here. Nothing was sent.`);
      if (e.code === 'slow' || e.status >= 500) throw new HelperError('no_group', 'Beeper didn’t confirm the group was started. Check your phone before trying again. No message was sent.');
      throw e;
    }
    const inIt = (chat.participants?.items ?? []).filter((p) => !p.isSelf);
    const right = chat.id && chat.type === 'group' && inIt.length === people.length && people.every(({ phone }, i) => inIt.some((p) => p.id === ids[i] || [p.phoneNumber, p.username, p.id].some((s) => phoneKey(s) === phone)));
    if (!right) throw new HelperError('wrong_chat', `${NAMES[service]} didn’t start a group with exactly those people. No message was sent.`);
    this.keep(chat, accounts);
    try {
      return { ...(await this.deliver(chat.id, service, { text })), chat: chat.id };
    } catch (e) {
      if (e.code === 'unsure') throw e;
      // Not to be tried again as it is: that would start another group.
      throw new HelperError('started', 'The group was started, but your message wasn’t sent. Write to it from your phone.');
    }
  }
}

const command = (cmd, args, timeout = 20_000) => new Promise((ok, no) => execFile(cmd, args, { timeout }, (e) => (e ? no(e) : ok())));

const imageType = (b) =>
  b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg'
  : b.subarray(0, 4).toString('latin1') === '\x89PNG' ? 'image/png'
  : b.subarray(0, 3).toString('latin1') === 'GIF' ? 'image/gif'
  : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
  : null;

/** The path inside asset://<account>/<path, as hex>: how Beeper’s iMessage code gives a PNG’s address. */
function assetPath(address) {
  const hex = /^asset:\/\/[^/]*\/((?:[0-9a-f]{2})+)$/i.exec(address)?.[1];
  const path = hex && Buffer.from(hex, 'hex').toString('utf8');
  return path && /^~?\//.test(path) ? path : null;
}

/** A path as a file:// address, written the way Beeper writes its own. */
const fileAddress = (path) => pathToFileURL(path).href.replaceAll('~', '%7E');

/** Every file path in what a tool answered, whether it came as JSON, a link or words. */
function paths(value) {
  if (Array.isArray(value)) return [...new Set(value.flatMap(paths))];
  if (value && typeof value === 'object') return paths(Object.entries(value).flatMap(([k, v]) => (k === 'data' ? [] : [v])));
  if (typeof value !== 'string') return [];
  try {
    if (/^\s*[[{]/.test(value)) return paths(JSON.parse(value));
  } catch {}
  return value.split('\n').flatMap((line) => {
    const at = /file:\/\/\/[^\s"'`<>)]+/.exec(line)?.[0] ?? /(?:^|[\s"'`(:])(\/(?:Users|private|var|tmp|home|root)\/[^"'`]+)/.exec(line)?.[1]?.trim();
    try {
      return at ? [at.startsWith('file:') ? fileURLToPath(at) : at] : [];
    } catch {
      return [];
    }
  });
}

/** Why a tool refused, in its own words, without anything that could be a name, number or path. */
function reason(said, fileName) {
  const words = (fileName ? said.replaceAll(fileName, '…') : said).replace(/["'`“‘][^"'`”’]*["'`”’]/g, '…').replace(/\S*[\d/@._:\\]\S*/g, '…').replace(/\s+/g, ' ').trim();
  return words ? ` (${words.slice(0, 80)})` : '';
}

/** A file straight from disk: only from where Messages and Beeper keep attachments, or where Beeper just saved one. */
async function readAttachment(path, justSaved) {
  const library = join(homedir(), 'Library');
  const homes = [join(library, 'Application Support', 'BeeperTexts'), justSaved ? await realpath(tmpdir()) : join(library, 'Messages', 'Attachments')];
  const real = await realpath(path);
  if (!homes.some((h) => real.startsWith(h + sep))) throw new HelperError('elsewhere', '');
  return readFile(real);
}

/** A photo any browser can show, at most 1600 pixels across. iPhone photos are often HEIC. */
async function showable(bytes) {
  // Apple’s own kind of PNG, which browsers can’t open, is always converted.
  const type = bytes.subarray(0, 64).includes('CgBI') ? null : imageType(bytes);
  if (type && bytes.length < (type === 'image/gif' ? 8 : 0.5) * 1024 * 1024) return { type, bytes };
  const dir = await mkdtemp(join(tmpdir(), 'ligatures-'));
  try {
    await writeFile(join(dir, 'in'), bytes);
    await command('/usr/bin/sips', ['-Z', '1600', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', join(dir, 'in'), '--out', join(dir, 'out.jpg')]);
    return { type: 'image/jpeg', bytes: await readFile(join(dir, 'out.jpg')) };
  } catch {
    if (type && bytes.length < 8 * 1024 * 1024) return { type, bytes };
    const kind = bytes.subarray(4, 8).toString('latin1') === 'ftyp' ? bytes.toString('latin1', 8, 12).replace(/\W/g, '') : 'unknown';
    log(`photo not converted: ${kind}`);
    throw new HelperError('no_photo', `Your Mac couldn’t convert it (${kind} format).`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs one of the Mac’s own converters on some bytes. Null if it can’t. */
async function convert(bytes, ext, run) {
  const dir = await mkdtemp(join(tmpdir(), 'ligatures-'));
  try {
    await writeFile(join(dir, 'in'), bytes);
    await run(join(dir, 'in'), join(dir, `out.${ext}`));
    const out = await readFile(join(dir, `out.${ext}`));
    return out.length ? out : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Sound every phone and browser plays. Signal on Android sends Ogg, and iMessage sends CAF. */
async function playable(bytes, type) {
  if (['audio/mp4', 'audio/x-m4a', 'audio/mpeg'].includes(type)) return { type: type === 'audio/mpeg' ? type : 'audio/mp4', bytes };
  const m4a = await convert(bytes, 'm4a', (from, to) => command('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', from, to]));
  return m4a ? { type: 'audio/mp4', bytes: m4a } : { type, bytes };
}

/** Video browsers play. iPhones send QuickTime, and long ones are too big to pass along. */
async function watchable(bytes, type) {
  if (type === 'video/mp4' && bytes.length < FILE_MAX) return { type, bytes };
  const mp4 = await convert(bytes, 'mp4', (from, to) => command('/usr/bin/avconvert', ['--source', from, '--preset', 'Preset1280x720', '--output', to], 90_000));
  return mp4 ? { type: 'video/mp4', bytes: mp4 } : { type, bytes };
}

/* The connection to Ligatures ------------------------------------------------------------- */

export async function run({ site, token, beeper, typing }) {
  const app = new Beeper(beeper);
  // Optional, and only there if typing.sh added it.
  if (typing?.signal || typing?.imessage) {
    try {
      const { Typing } = await import('./typing.mjs');
      app.extra = new Typing(typing, log);
    } catch (e) {
      log(`Typing indicators couldn’t start: ${e.code ?? e.name}`);
    }
  }
  const ops = { inbox: (a) => app.inbox(a), search: (a) => app.search(a), history: (a) => app.history(a), group: (a) => app.group(a), photo: (a) => app.photo(a), file: (a) => app.file(a), upload: (a, bytes) => app.upload(a, bytes), send: (a) => app.send(a), start: (a) => app.start(a), change: (a) => app.change(a), expire: (a) => app.expire(a), read: (a) => app.read(a), typing: (a) => app.typing(a), status: () => ({ version: VERSION, typing: app.extra?.status() ?? {} }) };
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
    ws.binaryType = 'arraybuffer';
    const arriving = new Map(); // request ID → { m, pieces, left }: photos on their way in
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
      let bytes;
      if (typeof data === 'string') {
        try {
          m = JSON.parse(data);
        } catch {
          return;
        }
        if (m.size) return void arriving.set(m.id, { m, pieces: [], left: m.size });
      } else {
        const b = Buffer.from(data);
        const a = arriving.get(b.toString('latin1', 0, 36));
        if (!a) return;
        a.pieces.push(b.subarray(36));
        a.left -= b.length - 36;
        if (a.left > 0) return;
        arriving.delete(a.m.id);
        m = a.m;
        bytes = Buffer.concat(a.pieces);
      }
      let reply;
      let file;
      try {
        if (!Object.hasOwn(ops, m.op)) throw new HelperError('update', 'The helper on your Mac is out of date. Connect it again.');
        reply = { id: m.id, ok: true, result: await ops[m.op](m.args, bytes) };
        if (reply.result?.file) {
          file = reply.result.file.bytes;
          reply = { id: m.id, ok: true, file: { type: reply.result.file.type, size: file.length } };
        }
      } catch (e) {
        const known = e instanceof HelperError;
        log(`${m.op} failed: ${known ? e.code : e.name}`);
        reply = { id: m.id, ok: false, code: known ? e.code : 'mac_error', error: known ? e.message : 'Something went wrong on your Mac.' };
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify(reply));
      for (let i = 0; file && i < file.length; i += PIECE) ws.send(Buffer.concat([Buffer.from(m.id, 'latin1'), file.subarray(i, i + PIECE)]));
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
  } else if (process.argv[3] === 'photos') {
    // `photos` is used by update.sh, to say right away whether photos will load.
    const problem = await new Beeper(config.beeper).tryPhoto().catch((e) => (e instanceof HelperError ? e.message : 'Something went wrong.'));
    console.log(`Photos from iMessage: ${problem ?? 'working.'}`);
  } else run(config);
}
