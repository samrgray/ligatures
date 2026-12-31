// The Messages page: every recent conversation with anyone in Ligatures, whichever way it came, the
// latest first. Signal, iMessage and texts come live from your Mac and email from Gmail. Nothing is
// saved on the server, and here only until the tab closes. Opening one opens the person’s card there.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const NAMES = { signal: 'Signal', imessage: 'iMessage or text', email: 'Email' };
const CHATS_EVERY = 20_000;
const MAIL_EVERY = 90_000;
const ENOUGH = 25; // keep looking through email until this many conversations show
const PAGES = 6; // at most this many pages in a row

let app = null; // { api, session, contact(id), face(contact), whenText, query, el, open, showing, handleError }
let open = null; // the conversation you opened last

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

/** Newest first, as far back as every source has been read, so nothing is missing in between. */
function rows() {
  const on = live().map((k) => src[k]);
  const floor = Math.max(0, ...on.filter((s) => s.next && !s.error).map((s) => s.from));
  const words = app.query().trim().toLowerCase().split(/\s+/).filter(Boolean);
  return on
    .flatMap((s) => [...s.rows.values()])
    .filter((r) => r.at >= floor)
    .map((r) => ({ ...r, people: r.contacts.map(app.contact).filter(Boolean) }))
    .filter((r) => r.people.length && words.every((w) => r.people.some((c) => c.search.includes(w)) || `${r.name ?? ''} ${r.subject ?? ''} ${r.message?.text ?? r.snippet}`.toLowerCase().includes(w)))
    .sort((a, b) => b.at - a.at);
}

/** Reads further back in whichever source is holding the list up. */
async function older(pages = PAGES) {
  const want = rows().length + ENOUGH;
  for (let i = 0; i < pages && rows().length < want; i++) {
    const k = live().filter((x) => src[x].next && !src[x].error).sort((a, b) => src[b].from - src[a].from)[0];
    if (!k || src[k].busy) return;
    await load(k, true);
  }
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
function hits(list) {
  const above = new Set(list.map((r) => r.message?.id ?? r.id));
  return hunt.rows.filter((r) => !above.has(r.message?.id ?? r.id)).map((r) => ({ ...r, people: r.contacts.map(app.contact).filter(Boolean) })).filter((r) => r.people.length);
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
  const about = r.group ? `${NAMES[r.service]} group with ${names(r.people)}` : NAMES[r.service];
  return `<li><button type="button" class="inbox-row${open === r.key ? ' open' : ''}" data-inbox="open" data-key="${esc(r.key)}">
      <span class="mini-av" aria-hidden="true">${app.face(r.people[0])}</span>
      <span class="inbox-text">
        <span class="mail-top"><span class="mail-who${r.unread ? ' unread' : ''}">${esc(title)}</span><span class="mail-when">${r.unread ? '<span class="inbox-dot" title="Unread"></span><span class="sr-only">Unread. </span>' : ''}${esc(app.whenText(r.at))}</span></span>
        ${mail ? `<span class="inbox-subject">${esc(r.subject || 'No subject')}</span>` : ''}
        <span class="mail-snippet">${esc(by)}${esc(said)}</span>
        <span class="mail-note">${esc(about)}</span>
      </span>
    </button>${r.message && !r.find && !r.unread ? `<button type="button" class="link inbox-unread" data-inbox="unread" data-key="${esc(r.key)}">Mark unread</button>` : ''}</li>`;
}

export function drawInbox() {
  for (const k of live()) if (!src[k].at && !src[k].busy) load(k).then(() => k === 'mail' && older());
  draw();
}

function draw() {
  const el = app.el();
  if (!el || !app.showing()) return;
  look();
  const on = live();
  const list = rows();
  const busy = on.some((k) => src[k].busy);
  const notes = on.flatMap((k) => (src[k].error ? [src[k].error] : src[k].errors)).map((e) => `<p class="mail-note error">${esc(e)} <button type="button" class="link" data-inbox="retry">Try again</button></p>`).join('');
  const setup = !on.length
    ? '<p>No messages here yet.</p><p class="muted">Connect a Mac in Settings for Signal, iMessage and texts. Connect Gmail from any contact with an email address.</p>'
    : '';
  const found = hits(list);
  const more = !hunt.q || !on.length ? '' : `${found.length ? `<h3 class="inbox-h">${list.length ? 'Also in messages' : 'In messages'}</h3><ul class="inbox-list">${found.map(row).join('')}</ul>` : ''}${hunt.busy ? '<p class="mail-note">Searching all messages…</p>' : hunt.error ? `<p class="mail-note error">${esc(hunt.error)}</p>` : ''}`;
  const loading = busy && on.some((k) => !src[k].at || src[k].next);
  const html = `<div class="inbox-page">
      ${notes}
      ${list.length ? `<ul class="inbox-list">${list.map(row).join('')}</ul>` : setup ? `<div class="rem-empty">${setup}</div>` : loading ? '<p class="mail-note">Loading…</p>' : notes ? '' : more ? '' : `<div class="rem-empty">${app.query().trim() ? 'No matches.' : 'No recent conversations with your contacts.'}</div>`}
      ${more}
      ${on.some((k) => src[k].next && !src[k].error) && (list.length || !loading) ? `<div><button type="button" class="link" data-inbox="older"${loading ? ' disabled' : ''}>${loading ? 'Loading…' : 'Show older'}</button></div>` : ''}
    </div>`;
  if (el.dataset.drawn === html) return;
  const key = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.innerHTML = html;
  el.dataset.drawn = html;
  if (key) el.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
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
    if (t.dataset.inbox === 'retry') return live().forEach((k) => load(k));
    const list = rows();
    const r = [...list, ...hits(list)].find((x) => x.key === t.dataset.key);
    if (!r) return;
    if (t.dataset.inbox === 'unread') {
      src.chats.rows.get(r.key).unread = true;
      draw();
      return app.api('/chats/read', { method: 'POST', body: { contactId: r.people[0].id, chat: r.id, unread: true } }).catch(app.handleError);
    }
    open = r.key;
    // Opening one reads it, on your phone and Mac too. Email stays as it is in Gmail.
    if (r.message && !r.find) src.chats.rows.get(r.key).unread = false;
    draw();
    app.open(r.people[0].id, r);
  });
  setInterval(() => {
    if (!app.showing() || document.hidden) return;
    if (uses.chats() && Date.now() - src.chats.at > CHATS_EVERY) load('chats');
    if (uses.mail() && Date.now() - src.mail.at > MAIL_EVERY) load('mail');
  }, 3000);
}
