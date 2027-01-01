// The Messages page: every recent conversation with anyone in Ligatures, the latest first, with a tab
// for messages and one for email. Signal, iMessage and texts come live from your Mac and email from Gmail. Nothing is
// saved on the server, and here only until the tab closes. Opening one shows just the conversation.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const NAMES = { signal: 'Signal', imessage: 'iMessage or text', email: 'Email' };
const TABS = { chats: 'Messages', mail: 'Emails' };
const FILTERS = { '': 'All', signal: 'Signal', imessage: 'Texts' };
const ICONS = {
  // Signal’s own mark, from Simple Icons (CC0).
  signal: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0q-.934 0-1.83.139l.17 1.111a11 11 0 0 1 3.32 0l.172-1.111A12 12 0 0 0 12 0M9.152.34A12 12 0 0 0 5.77 1.742l.584.961a10.8 10.8 0 0 1 3.066-1.27zm5.696 0-.268 1.094a10.8 10.8 0 0 1 3.066 1.27l.584-.962A12 12 0 0 0 14.848.34M12 2.25a9.75 9.75 0 0 0-8.539 14.459c.074.134.1.292.064.441l-1.013 4.338 4.338-1.013a.62.62 0 0 1 .441.064A9.7 9.7 0 0 0 12 21.75c5.385 0 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25m-7.092.068a12 12 0 0 0-2.59 2.59l.909.664a11 11 0 0 1 2.345-2.345zm14.184 0-.664.909a11 11 0 0 1 2.345 2.345l.909-.664a12 12 0 0 0-2.59-2.59M1.742 5.77A12 12 0 0 0 .34 9.152l1.094.268a10.8 10.8 0 0 1 1.269-3.066zm20.516 0-.961.584a10.8 10.8 0 0 1 1.27 3.066l1.093-.268a12 12 0 0 0-1.402-3.383M.138 10.168A12 12 0 0 0 0 12q0 .934.139 1.83l1.111-.17A11 11 0 0 1 1.125 12q0-.848.125-1.66zm23.723.002-1.111.17q.125.812.125 1.66c0 .848-.042 1.12-.125 1.66l1.111.172a12.1 12.1 0 0 0 0-3.662M1.434 14.58l-1.094.268a12 12 0 0 0 .96 2.591l-.265 1.14 1.096.255.36-1.539-.188-.365a10.8 10.8 0 0 1-.87-2.35m21.133 0a10.8 10.8 0 0 1-1.27 3.067l.962.584a12 12 0 0 0 1.402-3.383zm-1.793 3.848a11 11 0 0 1-2.345 2.345l.664.909a12 12 0 0 0 2.59-2.59zm-19.959 1.1L.357 21.48a1.8 1.8 0 0 0 2.162 2.161l1.954-.455-.256-1.095-1.953.455a.675.675 0 0 1-.81-.81l.454-1.954zm16.832 1.769a10.8 10.8 0 0 1-3.066 1.27l.268 1.093a12 12 0 0 0 3.382-1.402zm-10.94.213-1.54.36.256 1.095 1.139-.266c.814.415 1.683.74 2.591.961l.268-1.094a10.8 10.8 0 0 1-2.35-.869zm3.634 1.24-.172 1.111a12.1 12.1 0 0 0 3.662 0l-.17-1.111q-.812.125-1.66.125a11 11 0 0 1-1.66-.125"/></svg>',
  imessage: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5C6.2 2.5 1.5 6.4 1.5 11.2c0 2.8 1.6 5.3 4.1 6.9-.2 1.2-.8 2.3-1.7 3.2-.2.2 0 .6.3.6 2-.1 3.9-.9 5.3-2.1.8.1 1.6.2 2.5.2 5.8 0 10.5-3.9 10.5-8.8S17.8 2.5 12 2.5z"/></svg>',
  group: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.5" r="3.25"/><path d="M2.75 19c.3-3.3 2.9-5.25 6.25-5.25s5.95 1.95 6.25 5.25"/><path d="M15.5 5.5a3.1 3.1 0 0 1 0 6M17.5 14.1c2.1.6 3.5 2.3 3.75 4.9"/></svg>',
};
const CHATS_EVERY = 20_000;
const MAIL_EVERY = 90_000;
const FEW = 10;
const ENOUGH = 25; // keep looking through email until this many conversations show
const PAGES = 6; // at most this many pages in a row

let app = null; // { api, session, contact(id), face(contact), whenText, query, el, open, showing, handleError }
// Optional: shows(contact), whether conversations with them belong here now, and listName(), the list that’s down to.
// opened(): the key of the conversation showing now, and close().
const kept = new Map(); // conversations you’ve opened, for Back and Forward

/* The tab and filter you chose, remembered in this browser. */
const KEPT = 'ligature-inbox';
const view = { tab: '', filter: '' };
try {
  Object.assign(view, JSON.parse(localStorage.getItem(KEPT) ?? '{}'));
} catch {
  /* nothing kept */
}
if (!(view.filter in FILTERS)) view.filter = '';
/** The tab on show. Until you choose, it’s the one that’s connected. */
const tab = () => (view.tab in TABS ? view.tab : uses.mail() && !uses.chats() ? 'mail' : 'chats');

function choose(what) {
  Object.assign(view, what);
  try {
    localStorage.setItem(KEPT, JSON.stringify(view));
  } catch {
    /* storage unavailable: it resets next time */
  }
  draw();
  fill();
}

const fresh = () => ({ rows: new Map(), next: null, from: 0, at: 0, connected: null, error: '', errors: [], busy: false });
const src = { chats: fresh(), mail: fresh() };

const uses = {
  chats: () => app.session()?.messages === 'on',
  mail: () => !app.session()?.off?.includes('gmail') && (app.session()?.accounts ?? []).some((a) => a.canReadEmail),
};
const live = () => Object.keys(src).filter((k) => uses[k]());

const ask = {
  async chats(before) {
    const r = await app.api(`/chats/inbox${before ? `?before=${encodeURIComponent(before)}` : ''}`);
    return { ...r, rows: r.chats.map((c) => ({ ...c, key: c.id, at: c.message.at, unread: c.unread > 0 })) };
  },
  async mail(page) {
    const r = await app.api(`/messages/inbox${page ? `?page=${encodeURIComponent(page)}` : ''}`);
    return { ...r, rows: r.messages.map((m) => ({ ...m, key: `${m.accountId} ${m.threadId}`, service: 'email' })) };
  },
};

async function load(kind, older = false) {
  const s = src[kind];
  if (s.busy || (older && !s.next)) return;
  s.busy = true;
  if (older || !s.at) draw();
  try {
    const r = await ask[kind](older ? s.next : null);
    if (!older) for (const [k, row] of s.rows) if (row.at >= r.from) s.rows.delete(k); // gone, or about to be put back
    // A conversation made of several threads may have been listed under one of them before.
    for (const row of r.rows) for (const id of row.chats ?? []) if (id !== row.key) s.rows.delete(id);
    // What arrives in the conversation you’re looking at is read.
    for (const row of r.rows) if (row.unread && row.message && row.key === app.opened() && !document.hidden) read(row);
    for (const row of r.rows) if (!(s.rows.get(row.key)?.at >= row.at)) s.rows.set(row.key, row); // the latest in each email thread
    // A check for new ones leaves your place further back alone, unless there could be a gap.
    if (older || !s.at || s.error || Date.now() - s.at > 10 * 60_000) {
      if (!older) for (const [k, row] of s.rows) if (row.at < r.from) s.rows.delete(k);
      Object.assign(s, { next: r.next, from: r.from ?? 0 });
    }
    Object.assign(s, { connected: r.connected, error: '', errors: r.errors ?? [] });
  } catch (e) {
    s.error = e.message;
    if (e.code === 'signed_out') app.handleError(e);
  }
  s.at = Date.now();
  s.busy = false;
  draw();
}

function read(r) {
  r.unread = false;
  app.api('/chats/read', { method: 'POST', body: { contactId: r.contacts[0], chat: r.id } }).catch(() => {});
}

/** Marks the row of the conversation on show. */
export function markInbox() {
  for (const b of app.el()?.querySelectorAll('.inbox-row') ?? []) b.classList.toggle('open', b.dataset.key === app.opened());
}

/** A conversation by its key, for Back, Forward and reloading the page: null if it isn’t among the recent ones. */
export async function findInbox(key) {
  for (const k of live()) {
    for (let i = 0; i < 100 && !src[k].at; i++) await new Promise((r) => setTimeout(r, 100));
  }
  const r = live().map((k) => src[k].rows.get(key)).find(Boolean) ?? kept.get(key);
  const row = r && withPeople(r);
  return row?.people.length ? row : null;
}

/** In the filter you chose. Email has none. */
const wanted = (r) => r.service === 'email' || !view.filter || r.service === view.filter;
/** With everyone in it who’s in Ligatures. `here`: someone in it is in the list being viewed. */
const withPeople = (r) => {
  const people = r.contacts.map(app.contact).filter(Boolean);
  return { ...r, people, here: people.some((c) => app.shows?.(c) ?? true) };
};

/** One tab’s conversations, newest first. */
function rows(k = tab()) {
  if (!uses[k]()) return [];
  const words = app.query().trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...src[k].rows.values()]
    .filter(wanted)
    .map(withPeople)
    .filter((r) => r.here && words.every((w) => r.people.some((c) => c.search.includes(w)) || `${r.name ?? ''} ${r.subject ?? ''} ${r.message?.text ?? r.snippet}`.toLowerCase().includes(w)))
    .sort((a, b) => b.at - a.at);
}

/** Reads further back in one tab. */
async function older(k = tab(), pages = PAGES) {
  const want = rows(k).length + ENOUGH;
  for (let i = 0; i < pages && rows(k).length < want; i++) {
    if (!uses[k]() || !src[k].next || src[k].error || src[k].busy) return;
    await load(k, true);
  }
}

/** A page can hold few of what you’re looking for, so look a little further if the list is short. */
function fill(k = tab()) {
  if (src[k].at && !app.query().trim() && rows(k).length < FEW) older(k);
}

/* Searching further back than what’s loaded, in the messages themselves. */

let hunt = { q: '', rows: [], busy: false, error: '', timer: null };

function look() {
  const q = app.query().trim();
  if (q === hunt.q) return;
  clearTimeout(hunt.timer);
  hunt = { q, rows: [], busy: q.length > 1 && live().length > 0, error: '', timer: null };
  if (hunt.busy) hunt.timer = setTimeout(() => search(hunt), 500);
}

async function search(h) {
  const where = {
    chats: async () => (await app.api(`/chats/search?q=${encodeURIComponent(h.q)}`)).chats.map((c) => ({ ...c, key: `hit ${c.message.id}`, at: c.message.at, unread: false, find: c.message.id })),
    mail: async () => (await app.api(`/messages/inbox?q=${encodeURIComponent(h.q)}`)).messages.map((m) => ({ ...m, key: `hit ${m.accountId} ${m.id}`, service: 'email' })),
  };
  const got = await Promise.allSettled(live().map((k) => where[k]()));
  h.rows = got.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).sort((a, b) => b.at - a.at);
  h.error = got.find((r) => r.status === 'rejected')?.reason.message ?? '';
  h.busy = false;
  if (h === hunt) draw();
}

/** What the search found that isn’t already in the list above. */
function hits(list, k = tab()) {
  const above = new Set(list.map((r) => r.message?.id ?? r.id));
  return hunt.rows
    .filter((r) => (r.service === 'email') === (k === 'mail') && wanted(r) && !above.has(r.message?.id ?? r.id))
    .map(withPeople)
    .filter((r) => r.here);
}

const names = (people) => {
  const all = people.map((c) => c.displayName || 'No name');
  return all.length > 3 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(', ');
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function row(r) {
  const mail = r.service === 'email';
  const m = r.message ?? r;
  const said = mail ? r.snippet : [m.text, ...m.attachments.map(cap)].filter(Boolean).join(' · ');
  const by = m.direction === 'out' ? 'You: ' : r.group && m.sender ? `${m.sender}: ` : '';
  const title = r.group ? r.name || 'Group' : names(r.people);
  const several = r.group || r.people.length > 1;
  const face = `<span class="inbox-face" aria-hidden="true"><span class="mini-av${several ? ' is-group' : ''}">${several ? ICONS.group : app.face(r.people[0])}</span>${mail ? '' : `<span class="inbox-via ${r.service}" title="${NAMES[r.service]}">${ICONS[r.service]}</span>`}</span>`;
  return `<li><button type="button" class="inbox-row${app.opened() === r.key ? ' open' : ''}" data-inbox="open" data-key="${esc(r.key)}">
      ${face}
      <span class="inbox-text">
        <span class="mail-top"><span class="mail-who${r.unread ? ' unread' : ''}">${esc(title)}</span><span class="mail-when">${r.unread ? '<span class="inbox-dot" title="Unread"></span><span class="sr-only">Unread. </span>' : ''}${esc(app.whenText(r.at))}</span></span>
        ${mail ? `<span class="inbox-subject">${esc(r.subject || 'No subject')}</span>` : ''}
        <span class="mail-snippet">${esc(by)}${esc(said)}</span>
        ${r.group ? `<span class="mail-note">Group with ${esc(names(r.people))}</span>` : ''}${mail ? '' : `<span class="sr-only">${NAMES[r.service]}</span>`}
      </span>
    </button>${r.message && !r.find && !r.unread ? `<button type="button" class="link inbox-unread" data-inbox="unread" data-key="${esc(r.key)}">Mark unread</button>` : ''}</li>`;
}

export function drawInbox() {
  for (const k of live()) if (!src[k].at && !src[k].busy) load(k).then(() => fill(k));
  draw();
}

function draw() {
  const el = app.el();
  if (!el || !app.showing()) return;
  look();
  const k = tab();
  const on = uses[k]();
  const s = src[k];
  const list = rows();
  const typed = app.query().trim();
  const notes = (!on ? [] : s.error ? [s.error] : s.errors).map((e) => `<p class="mail-note error">${esc(e)} <button type="button" class="link" data-inbox="retry">Try again</button></p>`).join('');
  const found = on ? hits(list) : [];
  const more = !hunt.q || !on ? '' : `${found.length ? `<h3 class="inbox-h">${list.length ? 'Also in messages' : 'In messages'}</h3><ul class="inbox-list">${found.map(row).join('')}</ul>` : ''}${hunt.busy ? '<p class="mail-note">Searching…</p>' : hunt.error ? `<p class="mail-note error">${esc(hunt.error)}</p>` : ''}`;
  const loading = on && (!s.at || (s.busy && !!s.next));
  const other = k === 'mail' ? 'chats' : 'mail';
  const there = rows(other);
  const elsewhere = typed && (there.length || hits(there, other).length);
  const within = app.listName?.();
  const empty = !on
    ? k === 'mail'
      ? '<p>No email here yet.</p><p class="muted">Connect Gmail from any contact with an email address.</p>'
      : '<p>No messages here yet.</p><p class="muted">Connect a Mac in Settings for Signal, iMessage and texts.</p>'
    : typed
      ? `<p>No matches.</p>${elsewhere ? `<p><button type="button" class="link" data-inbox="tab" data-pick="${other}">Look in ${TABS[other]}</button></p>` : ''}`
      : `<p>No recent ${k === 'mail' ? 'email' : view.filter === 'signal' ? 'Signal conversations' : view.filter ? 'texts' : 'conversations'} with ${within ? `anyone in ${esc(within)}` : 'your contacts'}.</p>`;
  const unread = k === 'mail' && rows('chats').some((r) => r.unread);
  const button = (what, id, name, now, extra = '') => `<button type="button" data-inbox="${what}" data-pick="${id}" data-key="${what} ${id}" aria-pressed="${now}">${extra}${name}</button>`;
  const bar = `<div class="inbox-bar">
      <div class="seg" role="group" aria-label="Show">${Object.entries(TABS).map(([id, name]) => button('tab', id, name, id === k, id === 'chats' && unread ? '<span class="inbox-dot" title="Unread"></span><span class="sr-only">Unread. </span>' : '')).join('')}</div>
      ${k === 'chats' && on ? `<div class="inbox-filters" role="group" aria-label="Filter">${Object.entries(FILTERS).map(([id, name]) => button('filter', id, name, id === view.filter, id ? `<span class="inbox-icon ${id}" aria-hidden="true">${ICONS[id]}</span>` : '')).join('')}</div>` : ''}
    </div>`;
  const html = `<div class="inbox-page">
      ${bar}
      ${notes}
      ${list.length ? `<ul class="inbox-list">${list.map(row).join('')}</ul>` : loading ? '<p class="mail-note">Loading…</p>' : notes || more ? '' : `<div class="rem-empty">${empty}</div>`}
      ${more}
      ${on && s.next && !s.error && (list.length || !loading) ? `<div><button type="button" class="link" data-inbox="older"${loading ? ' disabled' : ''}>${loading ? 'Loading…' : 'Show older'}</button></div>` : ''}
    </div>`;
  if (el.dataset.drawn === html) return;
  const key = el.contains(document.activeElement) ? document.activeElement.dataset.key : null; // the tabs have one too
  el.innerHTML = html;
  el.dataset.drawn = html;
  if (key) el.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

/** The list being viewed changed: there may be few left, so look further back. */
export function listChanged() {
  draw();
  fill();
}

/** Looks for new conversations now, after starting one. */
export const refreshInbox = () => uses.chats() && load('chats');

/** Forget everything, for when the Mac or an account is disconnected. */
export function clearInbox() {
  Object.assign(src, { chats: fresh(), mail: fresh() });
  hunt = { q: '', rows: [], busy: false, error: '', timer: null };
}

export function initInbox(deps) {
  app = deps;
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-inbox]');
    if (!t || t.disabled) return;
    if (t.dataset.inbox === 'new') return;
    if (t.dataset.inbox === 'older') return older();
    if (t.dataset.inbox === 'retry') return load(tab());
    if (t.dataset.inbox === 'tab') return choose({ tab: t.dataset.pick });
    if (t.dataset.inbox === 'filter') return choose({ filter: t.dataset.pick });
    const list = rows();
    const r = [...list, ...hits(list)].find((x) => x.key === t.dataset.key);
    if (!r) return;
    if (t.dataset.inbox === 'unread') {
      if (app.opened() === r.key) app.close();
      src.chats.rows.get(r.key).unread = true;
      draw();
      return app.api('/chats/read', { method: 'POST', body: { contactId: r.people[0].id, chat: r.id, unread: true } }).catch(app.handleError);
    }
    kept.set(r.key, r);
    // Opening one reads it, on your phone and Mac too. Email stays as it is in Gmail.
    if (r.message && !r.find) src.chats.rows.get(r.key).unread = false;
    draw();
    app.open(r);
  });
  setInterval(() => {
    if (!app.showing() || document.hidden) return;
    if (uses.chats() && Date.now() - src.chats.at > CHATS_EVERY) load('chats');
    if (uses.mail() && Date.now() - src.mail.at > MAIL_EVERY) load('mail');
  }, 3000);
}
