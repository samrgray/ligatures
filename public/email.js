// Recent email with the open contact, and replying from here. Fetched live from Gmail each time;
// nothing is saved on the server, and here only until the tab closes.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FIRST = 5; // shown before “Show more”
const FRESH = 2 * 60_000;

let app = null; // { api, toast, handleError, session, contact, people, whenText, autosize, connect, icons }
const people = new Map(); // contact ID → what’s loaded and typed for them

const emailsOf = (d) => [...new Set(d.card.emails.map((e) => e.value.trim()).filter(Boolean))];
const googleAccounts = () => (app.session()?.accounts ?? []).filter((a) => a.provider === 'google');
const reads = () => googleAccounts().some((a) => a.canReadEmail);

function stateFor(d) {
  const key = emailsOf(d).join('\n').toLowerCase();
  let st = people.get(d.id);
  if (!st || st.key !== key) {
    st = { key, status: 'idle', error: '', errors: [], messages: [], next: null, shown: FIRST, at: 0, open: null, bodies: {}, quotes: {}, compose: null, formatted: null, busy: false, more: false };
    people.set(d.id, st);
  }
  return st;
}

/** Web addresses in a message’s text, as links. */
export function linked(text) {
  return String(text)
    .split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'’”])/g)
    .map((s, i) => (i % 2 ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s.length > 70 ? `${s.slice(0, 68)}…` : s)}</a>` : esc(s)))
    .join('');
}

const personName = (a) => a?.name || a?.email || '';

const FILES_MAX = 18 * 1024 * 1024; // Gmail’s 25 MB, less what encoding adds
const written = (a) => (a.name && a.name !== a.email ? `${/[,;<>"@]/.test(a.name) ? `"${a.name.replace(/"/g, '')}"` : a.name} <${a.email}>` : a.email);
const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const query = (d, m) => `contact=${encodeURIComponent(d.id)}&account=${encodeURIComponent(m.accountId)}&message=${encodeURIComponent(m.id)}`;

/** “Ava Chen <ava@x.com>, ben@x.com” as addresses. Whatever isn’t one comes back as `bad`. */
function readAddresses(text) {
  const out = [];
  for (const part of text.match(/(?:"[^"]*"|[^,;\n])+/g) ?? []) {
    const s = part.trim();
    if (!s) continue;
    const m = /^(.*?)<\s*([^<>\s]+)\s*>$/.exec(s);
    const email = m ? m[2] : s;
    if (!/^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/.test(email)) return { bad: s };
    out.push({ email, name: m ? m[1].trim().replace(/^"(.*)"$/, '$1') : '' });
  }
  return { list: out };
}

function openMessage(d, st, m) {
  const b = st.bodies[m.id];
  if (!b) return '<p class="mail-note">Loading…</p>';
  if (b.error) return `<p class="mail-note error">${esc(b.error)}</p>`;
  const cc = new Set((b.cc ?? []).map((a) => a.email.toLowerCase()));
  const to = b.to.filter((a) => !cc.has(a.email.toLowerCase())).map(personName).join(', ');
  const id = esc(m.id);
  const act = (what, label) => `<button type="button" class="btn" data-mail="${what}" data-id="${id}">${label}</button>`;
  const files = b.files ?? b.attachments.map((name) => ({ name, size: 0 }));
  const designed = st.formatted?.id === m.id;
  const composing = st.compose?.id === m.id;
  return `<div class="mail-full">
      <p class="mail-note">${esc(personName(b.from))}${to ? ` to ${esc(to)}` : ''}${b.cc?.length ? `, Cc ${esc(b.cc.map(personName).join(', '))}` : ''}</p>
      ${
        designed
          ? `<iframe class="mail-frame" title="${esc(m.subject || 'Email')}" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" src="/api/messages/formatted?${esc(query(d, m))}${st.formatted.images ? '&amp;images=1' : ''}"></iframe>
             <button type="button" class="link" data-mail="images" data-id="${id}" hidden>Load pictures (the sender may see that you opened it)</button>`
          : `<div class="mail-text">${linked(b.text) || '<span class="mail-note">No text in this email.</span>'}</div>
             ${b.quoted ? `<button type="button" class="link" data-mail="quote" data-id="${id}" aria-expanded="${!!st.quotes[m.id]}">${st.quotes[m.id] ? 'Hide' : 'Show'} earlier messages</button>${st.quotes[m.id] ? `<div class="mail-text quoted">${linked(b.quoted)}</div>` : ''}` : ''}`
      }
      ${b.formatted ? `<button type="button" class="link" data-mail="formatted" data-id="${id}">${designed ? 'Show as text' : 'Show original design'}</button>` : ''}
      ${files.length ? `<ul class="mail-files" aria-label="Attachments">${files.map((f, n) => `<li><a href="/api/messages/attachment?${esc(query(d, m))}&amp;n=${n}" download="${esc(f.name)}" data-mail="file">${esc(f.name)}</a>${f.size ? ` <span class="mail-note">${sizeText(f.size)}</span>` : ''}</li>`).join('')}</ul>` : ''}
      ${
        composing
          ? composer(st)
          : `<div class="mail-actions">${b.replyTo ? act('reply', 'Reply') : ''}${b.replyAll ? act('all', 'Reply All') : ''}${act('forward', 'Forward')}<a class="btn" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">Open in Gmail</a></div>`
      }
    </div>`;
}

/** Everything you write goes through here: a new email, a reply, a reply to everyone, or a forward. */
function composer(st) {
  const f = st.compose;
  const off = st.busy ? ' disabled' : '';
  const line = (k, label) => `<div class="mail-line"><label for="mail-${k}">${label}</label><input type="text" id="mail-${k}" data-mail-input="${k}" list="mail-people" autocomplete="off" spellcheck="false" value="${esc(f[k])}"${off}></div>`;
  const original = f.mode === 'forward' ? st.bodies[f.id]?.files ?? [] : [];
  return `<div class="mail-form">
      ${line('to', 'To')}
      ${f.more ? line('cc', 'Cc') + line('bcc', 'Bcc') : ''}
      ${f.mode === 'new' ? `<input type="text" data-mail-input="subject" aria-label="Subject" placeholder="Subject" autocomplete="off" value="${esc(f.subject)}"${off}>` : ''}
      <textarea data-mail-input="body" aria-label="Message" rows="${f.mode === 'new' ? 5 : 4}"${off}>${esc(f.body)}</textarea>
      ${f.mode === 'forward' ? `<p class="mail-note">The original goes below what you write${original.length ? `, with ${original.length === 1 ? 'its attachment' : `its ${original.length} attachments`}` : ''}.</p>` : ''}
      ${f.files.length ? `<ul class="mail-files" aria-label="Your attachments">${f.files.map((x, n) => `<li>${esc(x.name)} <span class="mail-note">${sizeText(x.size)}</span> <button type="button" class="link" data-mail="unfile" data-n="${n}" aria-label="Remove ${esc(x.name)}"${off}>Remove</button></li>`).join('')}</ul>` : ''}
      <datalist id="mail-people"></datalist>
      <div class="mail-actions"><button type="button" class="btn primary" data-mail="send"${off}>${st.busy ? 'Sending…' : 'Send'}</button><label class="btn mail-attach${st.busy ? ' off' : ''}">Attach<input type="file" multiple data-mail-file${off}></label>${f.more ? '' : `<button type="button" class="btn" data-mail="cc"${off}>Cc/Bcc</button>`}<button type="button" class="btn" data-mail="cancel"${off}>Cancel</button></div>
    </div>`;
}

function compose(d, st, mode, m) {
  const b = m && st.bodies[m.id];
  const all = mode === 'all' ? b.replyAll : null;
  const to = mode === 'new' ? [{ name: d.card.displayName ?? '', email: emailsOf(d)[0] }] : mode === 'forward' ? [] : all?.to ?? [b.replyTo];
  const cc = all?.cc ?? [];
  const line = (list) => list.map(written).join(', ');
  st.compose = { mode, id: m?.id ?? null, to: line(to), cc: line(cc), bcc: '', more: cc.length > 0, subject: '', body: '', files: [] };
  redraw(d.id);
  document.querySelector(mode === 'forward' ? '#mail-to' : `#mail [data-mail-input="${mode === 'new' ? 'subject' : 'body'}"]`)?.focus();
}

function mailRow(d, st, m, subject = true) {
  const open = st.open === m.id;
  return `<li class="mail-row${open ? ' open' : ''}">
    <button type="button" class="mail-head" data-mail="open" data-id="${esc(m.id)}" aria-expanded="${open}">
      <span class="mail-top"><span class="mail-who">${m.direction === 'out' ? 'You' : esc(personName(m.from))}</span><span class="mail-when">${esc(app.whenText(m.at))}</span></span>
      ${subject ? `<span class="mail-subject${m.unread ? ' unread' : ''}">${esc(m.subject || 'No subject')}</span>` : ''}
      ${open ? '' : `<span class="mail-snippet">${esc(m.snippet)}</span>`}
    </button>
    ${open ? openMessage(d, st, m) : ''}
  </li>`;
}

function inner(d) {
  const st = stateFor(d);
  const head = '<p class="mail-note">Live from Gmail. Ligatures doesn’t keep a copy.</p>';
  if (!reads()) {
    return `${head}<p class="mail-note">See recent email with them here, and reply. Google will ask you to let Ligatures read and send your Gmail. ${esc(app.unverified())}</p>
      <div><button type="button" class="btn" data-mail="connect">Connect Gmail…</button></div>`;
  }
  const shown = st.messages.slice(0, st.shown);
  const rows = shown
    .map((m) => mailRow(d, st, m))
    .join('');
  const loading = st.status === 'idle' || st.status === 'loading';
  let status = '';
  if (st.status === 'error') {
    status = `<p class="mail-note error">${esc(st.error)}</p><div>${
      st.code === 'gmail_read_scope' || st.code === 'reauth'
        ? '<button type="button" class="btn" data-mail="connect">Connect Gmail…</button>'
        : '<button type="button" class="link" data-mail="retry">Try again</button>'
    }</div>`;
  } else if (!st.messages.length) status = `<p class="mail-note">${loading ? 'Loading…' : st.next ? 'Nothing in the most recent matches.' : 'No email with them.'}</p>`;
  const more = st.messages.length > st.shown || st.next;
  return `${head}
    ${st.errors.map((e) => `<p class="mail-note error">${esc(e)}</p>`).join('')}
    ${rows ? `<ul class="mail-list">${rows}</ul>` : ''}
    ${status}
    ${st.compose?.mode === 'new' ? composer(st) : ''}
    <div class="mail-links">
      ${st.compose?.mode === 'new' ? '' : `<button type="button" class="link" data-mail="new">${app.icons.plus} New email</button>`}
      ${more && !loading ? `<button type="button" class="link" data-mail="more"${st.more ? ' disabled' : ''}>${st.more ? 'Loading…' : 'Show more'}</button>` : ''}
    </div>`;
}

/** One email thread on its own, for the Messages page: the emails with them in it, the latest first. */
function alone(d, st, t) {
  const list = inThread(st, t);
  return `<div class="thread-scroll" tabindex="-1">
      <h2 class="thread-subject">${esc(t.subject || 'No subject')}</h2>
      ${st.errors.map((e) => `<p class="mail-note error">${esc(e)}</p>`).join('')}
      <ul class="mail-list">${list.map((m) => mailRow(d, st, m, false)).join('')}</ul>
    </div>`;
}

const inThread = (st, t) => {
  const list = st.messages.filter((m) => m.threadId === t.threadId && m.accountId === t.accountId);
  return (list.some((m) => m.id === t.id) ? list : [...list, t]).sort((a, b) => b.at - a.at);
};
const only = () => app.thread?.() ?? null;
/** An email on show. One opened from the Messages page may be older than what’s loaded for them. */
const messageById = (st, id) => st.messages.find((x) => x.id === id) ?? (only()?.id === id ? only() : undefined);

export function mailAlone(d) {
  return `<section class="mail alone" id="mail" aria-label="Email">${alone(d, stateFor(d), only())}</section>`;
}

/** Whether a contact’s card has email: not if they have no address. */
export const hasMail = (d) => !app.session()?.off?.includes('gmail') && googleAccounts().length > 0 && emailsOf(d).length > 0;

/** Email on a contact’s card, in its Messages tab. */
export function mailSection(d) {
  return `<section class="own mail" id="mail" aria-label="Emails">${inner(d)}</section>`;
}

/** Redraw just this section, keeping your place in what you’re typing. */
function redraw(id) {
  const d = app.contact();
  const el = document.getElementById('mail');
  if (!el || d?.id !== id || el.classList.contains('alone') !== !!only()) return;
  const a = document.activeElement;
  const field = el.contains(a) ? a.dataset.mailInput : null;
  const place = field ? [a.selectionStart, a.selectionEnd] : null;
  const at = el.querySelector(':scope > .thread-scroll')?.scrollTop;
  el.innerHTML = only() ? alone(d, stateFor(d), only()) : inner(d);
  if (at) el.firstElementChild.scrollTop = at;
  size(el);
  watchFrame(d, el);
  if (field) {
    const again = el.querySelector(`[data-mail-input="${field}"]`);
    again?.focus({ preventScroll: true });
    if (place) again?.setSelectionRange(...place);
  }
}

const size = (el) => el.querySelectorAll('textarea').forEach((t) => app.autosize(t));

/** A designed email is as tall as it needs to be. Its pictures stay off until you ask. */
function watchFrame(d, el) {
  const frame = el.querySelector('.mail-frame');
  if (!frame) return;
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    if (!doc?.body) return;
    const fit = () => (frame.style.height = `${Math.min(4000, doc.documentElement.scrollHeight + 2)}px`);
    fit();
    new ResizeObserver(fit).observe(doc.body);
    const remote = doc.querySelector('[src^="http"], [src^="//"], [background^="http"]') || /url\(\s*["']?(https?:)?\/\//i.test(doc.documentElement.innerHTML);
    const button = el.querySelector('[data-mail="images"]');
    if (button) button.hidden = !remote || !!stateFor(d).formatted?.images;
  });
}

/** Called after the card is drawn: loads their email if it isn’t here or is a few minutes old. */
export function mailShown(d) {
  const el = document.getElementById('mail');
  if (!el || !d) return;
  size(el);
  watchFrame(d, el);
  const st = stateFor(d);
  if (reads() && st.status !== 'loading' && st.status !== 'error' && Date.now() - st.at > FRESH) load(d.id, st);
}

async function load(id, st) {
  st.status = 'loading';
  try {
    const r = await app.api(`/messages/history?contact=${encodeURIComponent(id)}`);
    Object.assign(st, { status: 'ready', messages: r.messages, next: r.next, errors: r.errors, at: Date.now() });
  } catch (e) {
    Object.assign(st, { status: 'error', error: e.message, code: e.code, at: Date.now() });
    if (e.code === 'signed_out') app.handleError(e);
  }
  redraw(id);
}

async function more(id, st) {
  st.shown += 10;
  if (st.next && st.messages.length < st.shown) {
    st.more = true;
    redraw(id);
    try {
      const r = await app.api(`/messages/history?contact=${encodeURIComponent(id)}&page=${encodeURIComponent(st.next)}`);
      const have = new Set(st.messages.map((m) => m.id));
      st.messages = [...st.messages, ...r.messages.filter((m) => !have.has(m.id))].sort((a, b) => b.at - a.at);
      st.next = r.next;
      st.errors = r.errors;
    } catch (e) {
      app.handleError(e);
    }
    st.more = false;
  }
  redraw(id);
}

async function open(id, st, m) {
  st.open = st.open === m.id ? null : m.id;
  redraw(id);
  if (!st.open || (st.bodies[m.id] && !st.bodies[m.id].error)) return;
  delete st.bodies[m.id];
  try {
    st.bodies[m.id] = await app.api(`/messages/thread?contact=${encodeURIComponent(id)}&account=${encodeURIComponent(m.accountId)}&message=${encodeURIComponent(m.id)}`);
  } catch (e) {
    st.bodies[m.id] = { error: e.message };
  }
  redraw(id);
}

/** Opens the email you chose on the Messages page, in its thread. */
export function openMail(d, m) {
  const st = stateFor(d);
  if (st.open !== m.id) open(d.id, st, m);
  else redraw(d.id);
}

async function send(id, st, path, data, files, sent) {
  if (st.busy) return;
  st.busy = true;
  redraw(id);
  let body = data;
  if (files.length) {
    body = new FormData();
    body.set('data', JSON.stringify(data));
    for (const f of files) body.append('file', f, f.name);
  }
  try {
    await app.api(path, { method: 'POST', body });
    sent();
    app.toast('Sent.');
    st.busy = false;
    redraw(id);
    await load(id, st); // the email just sent joins the list
  } catch (e) {
    st.busy = false;
    redraw(id);
    app.handleError(e); // what you wrote is still there
  }
}

async function click(t) {
  const d = app.contact();
  if (!d) return;
  const st = stateFor(d);
  const m = messageById(st, t.dataset.id);
  switch (t.dataset.mail) {
    case 'connect':
      return app.connect((googleAccounts().find((a) => a.id === d.account.id) ?? googleAccounts()[0]).id);
    case 'retry':
      load(d.id, st);
      return redraw(d.id);
    case 'more':
      return more(d.id, st);
    case 'open':
      return m && open(d.id, st, m);
    case 'quote':
      st.quotes[t.dataset.id] = !st.quotes[t.dataset.id];
      return redraw(d.id);
    case 'formatted':
      st.formatted = st.formatted?.id === m?.id ? null : { id: m.id, images: false };
      return redraw(d.id);
    case 'images':
      st.formatted = { id: m.id, images: true };
      return redraw(d.id);
    case 'new':
    case 'reply':
    case 'all':
    case 'forward':
      return compose(d, st, t.dataset.mail, m);
    case 'cc':
      st.compose.more = true;
      redraw(d.id);
      return document.getElementById('mail-cc')?.focus();
    case 'unfile':
      st.compose.files.splice(Number(t.dataset.n), 1);
      return redraw(d.id);
    case 'cancel':
      st.compose = null;
      return redraw(d.id);
    case 'send':
      return sendCompose(d, st);
  }
}

function sendCompose(d, st) {
  const f = st.compose;
  const field = (k) => document.querySelector(`#mail [data-mail-input="${k}"]`)?.focus();
  const people = {};
  for (const k of ['to', 'cc', 'bcc']) {
    const r = readAddresses(f[k]);
    if (r.bad) {
      app.toast(`“${r.bad}” isn’t an email address.`);
      return field(k);
    }
    people[k] = r.list;
  }
  if (!people.to.length && !people.cc.length && !people.bcc.length) return field('to');
  if (f.mode === 'new' && !f.subject.trim()) return field('subject');
  if (!f.body.trim() && !f.files.length && f.mode !== 'forward') return field('body');
  const done = () => {
    st.compose = null;
  };
  if (f.mode === 'new') {
    const from = googleAccounts().find((a) => a.canReadEmail && a.canEmail) ?? googleAccounts().find((a) => a.canEmail);
    if (!from) return app.connect(googleAccounts()[0].id);
    return send(d.id, st, '/messages/email', { accountId: from.id, ...people, subject: f.subject, body: f.body }, f.files, done);
  }
  const m = messageById(st, f.id);
  return send(d.id, st, '/messages/thread', { contactId: d.id, accountId: m.accountId, messageId: m.id, ...people, body: f.body, forward: f.mode === 'forward' }, f.files, done);
}

/** People you might mean, for the address being typed: the ones before it stay. */
function suggest(input) {
  const list = document.getElementById('mail-people');
  if (!list) return;
  const cut = Math.max(input.value.lastIndexOf(','), input.value.lastIndexOf(';')) + 1;
  const before = input.value.slice(0, cut) + (cut ? ' ' : '');
  const typed = input.value.slice(cut).trim();
  const hits = typed.length < 2 || typed.includes('>') ? [] : app.people(typed).slice(0, 8);
  list.innerHTML = hits.map((a) => `<option value="${esc(before + written(a))}"></option>`).join('');
}

export function initMail(deps) {
  app = deps;
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-mail]');
    if (t && !t.disabled) click(t);
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    const d = app.contact();
    if (!t.dataset?.mailInput || !d) return;
    const st = stateFor(d);
    if (st.compose) st.compose[t.dataset.mailInput] = t.value;
    if (t.getAttribute('list')) suggest(t);
    if (t.tagName === 'TEXTAREA') app.autosize(t);
  });
  document.addEventListener('change', (e) => {
    const d = app.contact();
    const f = d && e.target.dataset?.mailFile != null && stateFor(d).compose;
    if (!f) return;
    f.files.push(...e.target.files);
    if (f.files.reduce((n, x) => n + x.size, 0) > FILES_MAX) {
      f.files.splice(f.files.length - e.target.files.length);
      app.toast('That’s too big for Gmail. The most is 18 MB of attachments in all.');
    }
    redraw(d.id);
  });
}
