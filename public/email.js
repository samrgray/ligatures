// Recent email with the open contact, and replying from here. Fetched live from Gmail each time;
// nothing is saved on the server, and here only until the tab closes.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FIRST = 5; // shown before “Show more”
const FRESH = 2 * 60_000;

let app = null; // { api, toast, handleError, session, contact, whenText, autosize, connect, icons }
const people = new Map(); // contact ID → what’s loaded and typed for them

const emailsOf = (d) => [...new Set(d.card.emails.map((e) => e.value.trim()).filter(Boolean))];
const googleAccounts = () => (app.session()?.accounts ?? []).filter((a) => a.provider === 'google');
const reads = () => googleAccounts().some((a) => a.canReadEmail);

function stateFor(d) {
  const key = emailsOf(d).join('\n').toLowerCase();
  let st = people.get(d.id);
  if (!st || st.key !== key) {
    st = { key, status: 'idle', error: '', errors: [], messages: [], next: null, shown: FIRST, at: 0, open: null, bodies: {}, quotes: {}, replying: null, replies: {}, draft: null, busy: false, more: false };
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

function openMessage(st, m) {
  const b = st.bodies[m.id];
  if (!b) return '<p class="mail-note">Loading…</p>';
  if (b.error) return `<p class="mail-note error">${esc(b.error)}</p>`;
  const to = b.to.map(personName).join(', ');
  const replying = st.replying === m.id;
  return `<div class="mail-full">
      <p class="mail-note">${esc(personName(b.from))}${to ? ` to ${esc(to)}` : ''}</p>
      <div class="mail-text">${linked(b.text) || '<span class="mail-note">No text in this email.</span>'}</div>
      ${b.quoted ? `<button type="button" class="link" data-mail="quote" data-id="${esc(m.id)}" aria-expanded="${!!st.quotes[m.id]}">${st.quotes[m.id] ? 'Hide' : 'Show'} earlier messages</button>${st.quotes[m.id] ? `<div class="mail-text quoted">${linked(b.quoted)}</div>` : ''}` : ''}
      ${b.attachments.length ? `<p class="mail-note">Attached: ${b.attachments.map(esc).join(', ')}. Open in Gmail to see ${b.attachments.length === 1 ? 'it' : 'them'}.</p>` : ''}
      ${
        replying
          ? `<div class="mail-form">
              <label class="mail-note" for="mail-reply">Reply to ${esc(b.replyTo.name ? `${b.replyTo.name} (${b.replyTo.email})` : b.replyTo.email)}</label>
              <textarea id="mail-reply" data-mail-input="reply" data-id="${esc(m.id)}" rows="4"${st.busy ? ' disabled' : ''}>${esc(st.replies[m.id] ?? '')}</textarea>
              <div class="mail-actions"><button type="button" class="btn primary" data-mail="send-reply" data-id="${esc(m.id)}"${st.busy ? ' disabled' : ''}>${st.busy ? 'Sending…' : 'Send'}</button><button type="button" class="btn" data-mail="cancel-reply"${st.busy ? ' disabled' : ''}>Cancel</button></div>
            </div>`
          : `<div class="mail-actions">${b.replyTo ? `<button type="button" class="btn" data-mail="reply" data-id="${esc(m.id)}">Reply</button>` : ''}<a class="btn" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">Open in Gmail</a></div>`
      }
    </div>`;
}

function newForm(d, st) {
  const f = st.draft;
  const emails = emailsOf(d);
  const off = st.busy ? ' disabled' : '';
  return `<div class="mail-form">
      ${
        emails.length > 1
          ? `<label class="mail-note" for="mail-to">To</label><select id="mail-to" data-mail-input="to"${off}>${emails.map((e) => `<option${e === f.to ? ' selected' : ''}>${esc(e)}</option>`).join('')}</select>`
          : `<p class="mail-note">To ${esc(emails[0])}</p>`
      }
      <input type="text" data-mail-input="subject" aria-label="Subject" placeholder="Subject" autocomplete="off" value="${esc(f.subject)}"${off}>
      <textarea data-mail-input="body" aria-label="Message" rows="5"${off}>${esc(f.body)}</textarea>
      <div class="mail-actions"><button type="button" class="btn primary" data-mail="send-new"${off}>${st.busy ? 'Sending…' : 'Send'}</button><button type="button" class="btn" data-mail="cancel-new"${off}>Cancel</button></div>
    </div>`;
}

function inner(d) {
  const st = stateFor(d);
  const head = '<div class="own-h"><h2 id="mail-h">Email</h2><p>Live from Gmail. Ligatures doesn’t keep a copy.</p></div>';
  if (!reads()) {
    return `${head}<p class="mail-note">See recent email with them here, and reply. Google will ask you to let Ligatures read and send your Gmail. ${esc(app.unverified())}</p>
      <div><button type="button" class="btn" data-mail="connect">Connect Gmail…</button></div>`;
  }
  const shown = st.messages.slice(0, st.shown);
  const rows = shown
    .map((m) => {
      const open = st.open === m.id;
      return `<li class="mail-row${open ? ' open' : ''}">
        <button type="button" class="mail-head" data-mail="open" data-id="${esc(m.id)}" aria-expanded="${open}">
          <span class="mail-top"><span class="mail-who">${m.direction === 'out' ? 'You' : esc(personName(m.from))}</span><span class="mail-when">${esc(app.whenText(m.at))}</span></span>
          <span class="mail-subject${m.unread ? ' unread' : ''}">${esc(m.subject || 'No subject')}</span>
          ${open ? '' : `<span class="mail-snippet">${esc(m.snippet)}</span>`}
        </button>
        ${open ? openMessage(st, m) : ''}
      </li>`;
    })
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
    ${st.draft ? newForm(d, st) : ''}
    <div class="mail-links">
      ${st.draft ? '' : `<button type="button" class="link" data-mail="new">${app.icons.plus} New email</button>`}
      ${more && !loading ? `<button type="button" class="link" data-mail="more"${st.more ? ' disabled' : ''}>${st.more ? 'Loading…' : 'Show more'}</button>` : ''}
    </div>`;
}

/** The Email section of a contact’s card. Empty if they have no email address. */
export function mailSection(d) {
  if (app.session()?.off?.includes('gmail') || !googleAccounts().length || !emailsOf(d).length) return '';
  return `<section class="own mail" id="mail" aria-labelledby="mail-h">${inner(d)}</section>`;
}

/** Redraw just this section, keeping your place in what you’re typing. */
function redraw(id) {
  const d = app.contact();
  const el = document.getElementById('mail');
  if (!el || d?.id !== id) return;
  const a = document.activeElement;
  const field = el.contains(a) ? a.dataset.mailInput : null;
  const place = field && field !== 'to' ? [a.selectionStart, a.selectionEnd] : null;
  el.innerHTML = inner(d);
  size(el);
  if (field) {
    const again = el.querySelector(`[data-mail-input="${field}"]`);
    again?.focus({ preventScroll: true });
    if (place) again?.setSelectionRange(...place);
  }
}

const size = (el) => el.querySelectorAll('textarea').forEach((t) => app.autosize(t));

/** Called after the card is drawn: loads their email if it isn’t here or is a few minutes old. */
export function mailShown(d) {
  const el = document.getElementById('mail');
  if (!el || !d) return;
  size(el);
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

/** Opens one email on the card, from the Messages page. */
export function openMail(d, m) {
  const st = stateFor(d);
  if (!st.messages.some((x) => x.id === m.id)) st.messages = [...st.messages, m].sort((a, b) => b.at - a.at);
  st.shown = Math.max(st.shown, st.messages.findIndex((x) => x.id === m.id) + 1);
  if (st.open !== m.id) open(d.id, st, m);
  else redraw(d.id);
}

async function send(id, st, path, body, sent) {
  if (st.busy) return;
  st.busy = true;
  redraw(id);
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
  const m = st.messages.find((x) => x.id === t.dataset.id);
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
    case 'reply':
      st.replying = t.dataset.id;
      redraw(d.id);
      return document.getElementById('mail-reply')?.focus();
    case 'cancel-reply':
      st.replying = null;
      return redraw(d.id);
    case 'send-reply': {
      const text = st.replies[m?.id] ?? '';
      if (!m || !text.trim()) return document.getElementById('mail-reply')?.focus();
      return send(d.id, st, '/messages/thread', { contactId: d.id, accountId: m.accountId, messageId: m.id, to: st.bodies[m.id].replyTo.email, body: text }, () => {
        delete st.replies[m.id];
        st.replying = null;
      });
    }
    case 'new':
      st.draft = { to: emailsOf(d)[0], subject: '', body: '' };
      redraw(d.id);
      return document.querySelector('#mail [data-mail-input="subject"]')?.focus();
    case 'cancel-new':
      st.draft = null;
      return redraw(d.id);
    case 'send-new': {
      const f = st.draft;
      const blank = !f.subject.trim() ? 'subject' : !f.body.trim() ? 'body' : null;
      if (blank) return document.querySelector(`#mail [data-mail-input="${blank}"]`)?.focus();
      const from = googleAccounts().find((a) => a.canReadEmail && a.canEmail) ?? googleAccounts().find((a) => a.canEmail);
      if (!from) return app.connect(googleAccounts()[0].id);
      return send(d.id, st, '/messages/email', { accountId: from.id, mode: 'individual', recipients: [{ contactId: d.id, email: f.to, name: d.card.displayName || '' }], subject: f.subject, body: f.body }, () => {
        st.draft = null;
      });
    }
  }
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
    if (t.dataset.mailInput === 'reply') st.replies[t.dataset.id] = t.value;
    else if (st.draft) st.draft[t.dataset.mailInput] = t.value;
    if (t.tagName === 'TEXTAREA') app.autosize(t);
  });
}
