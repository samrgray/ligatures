// Recent Signal, iMessage and text messages with the open contact, and sending from here. They
// come live from your Mac each time (see public/mac/helper.mjs); nothing is saved on the server,
// and here only until the tab closes. Also the Mac part of Settings.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FIRST = 6; // shown before “Show earlier”
const POLL = 15_000;
const POLL_OFF = 60_000; // while the Mac can’t be reached
const NAMES = { signal: 'Signal', imessage: 'iMessage or text' };

let app = null; // { api, toast, handleError, session, contact, whenText, autosize, linked }
const people = new Map(); // contact ID → what’s loaded and typed for them

const on = () => app.session()?.messages === 'on';
const addresses = (d) => [...d.card.phones, ...d.card.emails].map((x) => x.value.trim()).filter(Boolean);

function stateFor(d) {
  const key = addresses(d).join('\n').toLowerCase();
  let st = people.get(d.id);
  if (!st || st.key !== key) {
    st = { key, status: 'idle', error: '', messages: [], groups: [], group: null, threads: {}, targets: [], services: [], next: null, from: 0, shown: FIRST, older: false, at: 0, more: false, text: st?.text ?? '', target: null, busy: false, request: null };
    people.set(d.id, st);
  }
  return st;
}

/** (503) 555-0142 for US numbers; others as they are. */
const pretty = (a) => a.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');

const visible = (st) => st.messages.filter((m) => m.at >= st.from);

function targetLabel(t, all) {
  const same = all.filter((x) => x.service === t.service);
  return same.length > 1 ? `${NAMES[t.service]}, ${pretty(t.address)}` : NAMES[t.service];
}

function bubbles(list, sender = false) {
  let day = '';
  let service = '';
  return list
    .map((m, i) => {
      const [d, time] = app.whenParts(m.at);
      const head = d !== day || m.service !== service;
      day = d;
      service = m.service;
      const following = list[i + 1];
      const last = !following || following.direction !== m.direction || following.at - m.at > 10 * 60_000 || following.service !== m.service || following.sender !== m.sender;
      const first = sender && m.sender && (head || list[i - 1].sender !== m.sender || list[i - 1].direction !== 'in');
      const what = m.attachments.length ? `<span class="chat-attached">${esc(m.attachments.map((a) => a[0].toUpperCase() + a.slice(1)).join(', '))}</span>` : '';
      const status = m.status === 'failed' ? '<span class="chat-failed">Not sent</span>' : m.status === 'sending' ? 'Sending…' : '';
      return `${head ? `<li class="chat-day">${esc(d)} · ${esc(NAMES[m.service])}</li>` : ''}<li class="chat ${m.direction}">
          ${first ? `<div class="chat-sender">${esc(m.sender)}</div>` : ''}
          <div class="chat-bubble"><span class="sr-only">${m.direction === 'out' ? 'You' : 'Them'}: </span>${app.linked(m.text)}${what}</div>
          ${last || status ? `<div class="chat-when">${status || esc(time)}</div>` : ''}
        </li>`;
    })
    .join('');
}

/** The groups they’re in with you: when you last wrote there and what it said. Opens to the latest. */
function groups(st) {
  if (!st.groups.length) return '';
  return `<h3 class="chat-groups-h">In groups with them</h3><ul class="mail-list">${st.groups
    .map((g) => {
      const open = st.group === g.id;
      const m = g.message;
      const thread = st.threads[g.id];
      const said = [m.text, ...m.attachments.map((a) => a[0].toUpperCase() + a.slice(1))].filter(Boolean).join(' · ');
      return `<li class="mail-row">
        <button type="button" class="mail-head" data-chat="group" data-id="${esc(g.id)}" aria-expanded="${open}">
          <span class="mail-top"><span class="mail-who">${esc(g.name || 'Group')}</span><span class="mail-when">${esc(app.whenText(m.at))}</span></span>
          <span class="mail-note">${esc(NAMES[g.service])} · ${g.count} people</span>
          ${open ? '' : `<span class="mail-snippet">${esc(m.direction === 'out' ? 'You' : m.sender || 'Someone')}: ${esc(said)}</span>`}
        </button>
        ${open ? (thread?.messages ? `<ul class="chat-list">${bubbles([...thread.messages].reverse(), true)}</ul>` : `<p class="mail-note${thread?.error ? ' error' : ''}">${esc(thread?.error ?? 'Loading…')}</p>`) : ''}
      </li>`;
    })
    .join('')}</ul>`;
}

function inner(d) {
  const st = stateFor(d);
  const head = '<div class="own-h"><h2 id="chats-h">Messages</h2><p>Signal, iMessage and texts, live from your Mac. Ligatures doesn’t keep a copy.</p></div>';
  const list = visible(st);
  const loading = st.status === 'idle' || st.status === 'loading';
  const more = list.length > st.shown || st.next;
  const note = st.status === 'error'
    ? `<p class="mail-note error">${esc(st.error)} <button type="button" class="link" data-chat="retry">Try again</button></p>`
    : !list.length ? `<p class="mail-note">${loading ? 'Loading…' : st.targets.length || st.next ? 'No recent messages with them.' : 'No way to message them from your Mac. They need a phone number, and Signal or Messages connected in Beeper.'}</p>` : '';
  const target = st.targets.find((t) => t.id === st.target) ?? st.targets[0];
  const off = st.busy ? ' disabled' : '';
  const form = !target
    ? ''
    : `<div class="mail-form chat-form">
        <textarea id="chat-text" data-chat-input="text" rows="1" aria-label="Message" placeholder="${target.existing ? 'Message' : 'Start a conversation'}"${off}>${esc(st.text)}</textarea>
        <div class="mail-actions">${
          st.targets.length > 1
            ? `<select data-chat-input="target" aria-label="Send with"${off}>${st.targets.map((t) => `<option value="${esc(t.id)}"${t === target ? ' selected' : ''}>${esc(targetLabel(t, st.targets))}</option>`).join('')}</select>`
            : `<span class="mail-note chat-via">${esc(NAMES[target.service])}</span>`
        }<button type="button" class="btn primary" data-chat="send"${off}>${st.busy ? 'Sending…' : 'Send'}</button></div>
      </div>`;
  return `${head}
    ${more && !loading ? `<div><button type="button" class="link" data-chat="more"${st.more ? ' disabled' : ''}>${st.more ? 'Loading…' : 'Show earlier'}</button></div>` : ''}
    ${list.length ? `<ul class="chat-list">${bubbles(list.slice(0, st.shown).reverse())}</ul>` : ''}
    ${note}
    ${form}
    ${groups(st)}`;
}

/** The Messages section of a contact’s card. Only there once a Mac is connected. */
export function chatsSection(d) {
  if (!on() || !addresses(d).length) return '';
  return `<section class="own mail chats" id="chats" aria-labelledby="chats-h">${inner(d)}</section>`;
}

/** Redraw just this section, keeping your place in what you’re typing. */
function redraw(id) {
  const d = app.contact();
  const el = document.getElementById('chats');
  if (!el || d?.id !== id) return;
  const html = inner(d);
  if (el.dataset.drawn === html) return; // nothing new: leave selections and menus alone
  const a = document.activeElement;
  const field = el.contains(a) ? a.dataset.chatInput : null;
  const place = field === 'text' ? [a.selectionStart, a.selectionEnd] : null;
  el.innerHTML = html;
  el.dataset.drawn = html;
  size(el);
  if (field) {
    const again = el.querySelector(`[data-chat-input="${field}"]`);
    again?.focus({ preventScroll: true });
    if (place) again?.setSelectionRange(...place);
  }
}

const size = (el) => el.querySelectorAll('textarea').forEach((t) => app.autosize(t));

/** Called after the card is drawn. */
export function chatsShown(d) {
  const el = document.getElementById('chats');
  if (!el || !d) return;
  size(el);
  const st = stateFor(d);
  if (st.status !== 'loading' && Date.now() - st.at > 5000) load(d.id, st);
}

const withExtra = (list, g) => (g && !list.some((x) => x.id === g.id) ? [...list, g] : list);

function load(id, st) {
  st.loading ??= fetchChats(id, st).finally(() => (st.loading = null));
  return st.loading;
}

async function fetchChats(id, st) {
  if (!st.at) st.status = 'loading';
  try {
    const r = await app.api(`/chats/history?contact=${encodeURIComponent(id)}`);
    if (!r.connected) app.session().messages = 'none';
    // Anything older that you loaded stays, unless so long has passed that there could be a gap.
    const oldest = Math.max(r.from ?? 0, 0);
    if (st.older && Date.now() - st.at < 10 * 60_000) {
      const fresh = new Set(r.messages.map((m) => m.id));
      st.messages = [...r.messages, ...st.messages.filter((m) => m.at < oldest && !fresh.has(m.id))].sort((a, b) => b.at - a.at);
    } else Object.assign(st, { messages: r.messages, next: r.next, from: r.from ?? 0, older: false });
    Object.assign(st, { status: 'ready', groups: withExtra(r.groups ?? [], st.extra), targets: r.targets, services: r.services, error: '' });
    // Keep sending the way the last message came, unless you’ve picked another.
    if (!st.targets.some((t) => t.id === st.target)) st.target = st.targets[0]?.id ?? null;
  } catch (e) {
    Object.assign(st, { status: 'error', error: e.message });
    if (e.code === 'signed_out') app.handleError(e);
  }
  st.at = Date.now();
  redraw(id);
  if (st.group && st.status === 'ready') loadGroup(id, st);
}

async function loadGroup(id, st) {
  const group = st.group;
  try {
    st.threads[group] = await app.api(`/chats/group?contact=${encodeURIComponent(id)}&group=${encodeURIComponent(group)}`);
  } catch (e) {
    if (!st.threads[group]?.messages) st.threads[group] = { error: e.message };
  }
  redraw(id);
}

/** Shows a conversation on the card, from the Messages page: a group opened, or their own ready to answer. */
export async function openChat(d, g) {
  const st = stateFor(d);
  const show = (what) => app.contact()?.id === d.id && document.querySelector(`#chats ${what}`)?.scrollIntoView({ block: what === '.chat-form' ? 'end' : 'start' });
  if (!g.group) {
    st.target = g.target;
    redraw(d.id);
    show('.chat-form');
    await st.loading;
    return show('.chat-form');
  }
  st.extra = g; // cards only list the latest few
  if (!st.groups.some((x) => x.id === g.id)) st.groups = [...st.groups, g];
  st.group = g.id;
  redraw(d.id);
  await Promise.all([st.loading, loadGroup(d.id, st)]);
  show('[aria-expanded="true"]');
}

async function more(id, st) {
  st.shown += 15;
  if (st.next && visible(st).length < st.shown) {
    st.more = true;
    redraw(id);
    try {
      const r = await app.api(`/chats/history?contact=${encodeURIComponent(id)}&page=${encodeURIComponent(st.next)}`);
      const have = new Set(st.messages.map((m) => m.id));
      Object.assign(st, { messages: [...st.messages, ...r.messages.filter((m) => !have.has(m.id))].sort((a, b) => b.at - a.at), next: r.next, from: r.from ?? 0, older: true });
    } catch (e) {
      app.handleError(e);
    }
    st.more = false;
  }
  redraw(id);
}

async function send(d, st) {
  const text = st.text.trim();
  const target = st.target ?? st.targets[0]?.id;
  if (!text) return document.getElementById('chat-text')?.focus();
  if (st.busy || !target) return;
  // If the connection drops, trying again reuses the same request, so it can’t send twice.
  const key = `${target}\n${text}`;
  if (st.request?.key !== key) st.request = { key, id: crypto.randomUUID() };
  st.busy = true;
  redraw(d.id);
  try {
    await app.api('/chats/send', { method: 'POST', body: { contactId: d.id, requestId: st.request.id, target, text } });
    st.text = '';
    st.request = null;
  } catch (e) {
    if (e.code) st.request = null; // the server answered, so another try is a new message
    app.handleError(e); // what you wrote is still there
  }
  st.busy = false;
  redraw(d.id);
  await load(d.id, st);
  // A brand-new conversation: carry on in it.
  if (!st.text) document.getElementById('chat-text')?.focus({ preventScroll: true });
}

/* Settings ----------------------------------------------------------------------------------- */

const mac = { info: null, command: '', error: '', timer: null };

export function macSettings() {
  if (app.session()?.messages === 'off' || !app.session()?.messages) return '';
  return `<div id="mac-settings">${macInner()}</div>`;
}

function macInner() {
  const m = mac.info?.mac;
  const row = (label, note, control) => `<div class="set-row"><div class="set-text"><div class="set-label">${label}</div><div class="set-note">${note}</div></div>${control}</div>`;
  const setup = mac.command
    ? `<ol class="mac-steps">
        <li>On a Mac that stays on, install <a href="https://www.beeper.com/download" target="_blank" rel="noopener noreferrer">Beeper</a> and add Signal and iMessage to it. When you link Signal, choose to transfer your message history.</li>
        <li>For texts to Android, on your iPhone open Settings, Apps, Messages, Text Message Forwarding, and turn on that Mac.</li>
        <li>On the Mac, open Terminal, paste this and press Return. It works once, for 15 minutes.
          <div class="mac-command"><code>${esc(mac.command)}</code><button type="button" class="btn" data-mac="copy">Copy</button></div></li>
      </ol>
      <p class="mail-note">It installs a small helper that runs while you’re signed in to the Mac and keeps it awake while plugged in.</p>`
    : '';
  return `<h4>Signal, iMessage and Texts</h4>
    <p>Shows your recent messages on each contact, and sends new ones, through Beeper on your Mac. Ligatures doesn’t keep a copy.</p>
    <div class="set-group">${
      m
        ? row(esc(m.name), m.online ? 'Connected' : 'Not reachable right now. It may be asleep or offline.', '<button type="button" class="btn" data-mac="remove">Disconnect</button>')
        : mac.command ? '' : row('Mac', mac.info ? 'None connected' : mac.error ? esc(mac.error) : 'Checking…', '<button type="button" class="btn" data-mac="connect">Connect a Mac…</button>')
    }</div>${m ? '' : setup}`;
}

const macDraw = () => {
  const el = document.getElementById('mac-settings');
  if (el) el.innerHTML = macInner();
  return !!el;
};

/** Called when Settings shows the Mac part: checks on it, and keeps checking while you set it up. */
export async function macShown() {
  clearTimeout(mac.timer);
  if (!document.getElementById('mac-settings')) return;
  try {
    mac.info = await app.api('/mac');
    mac.error = '';
    if (mac.info.mac) mac.command = '';
    app.session().messages = mac.info.mac ? 'on' : 'none';
  } catch (e) {
    mac.error = e.message;
  }
  if (macDraw() && document.getElementById('settings-dlg')?.open) mac.timer = setTimeout(macShown, mac.command ? 4000 : 20_000);
}

async function macClick(what) {
  try {
    if (what === 'connect') {
      mac.command = (await app.api('/mac', { method: 'POST' })).command;
      macDraw();
      return macShown();
    }
    if (what === 'copy') {
      await navigator.clipboard.writeText(mac.command);
      return app.toast('Copied.');
    }
    if (what === 'remove') {
      if (!(await app.confirm({ title: 'Disconnect this Mac?', body: 'Signal, iMessage and texts will no longer show in Ligatures. Your messages stay on the Mac.', action: 'Disconnect' }))) return;
      await app.api('/mac', { method: 'DELETE' });
      people.clear();
      app.cleared();
      return macShown();
    }
  } catch (e) {
    app.handleError(e);
  }
}

export function initChats(deps) {
  app = deps;
  document.addEventListener('click', (e) => {
    const m = e.target.closest?.('[data-mac]');
    if (m) return macClick(m.dataset.mac);
    const t = e.target.closest?.('[data-chat]');
    const d = app.contact();
    if (!t || t.disabled || !d) return;
    const st = stateFor(d);
    if (t.dataset.chat === 'more') more(d.id, st);
    else if (t.dataset.chat === 'group') {
      st.group = st.group === t.dataset.id ? null : t.dataset.id;
      redraw(d.id);
      if (st.group) loadGroup(d.id, st);
    } else if (t.dataset.chat === 'send') send(d, st);
    else if (t.dataset.chat === 'retry') load(d.id, st);
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    const d = app.contact();
    if (!t.dataset?.chatInput || !d) return;
    stateFor(d)[t.dataset.chatInput] = t.value;
    if (t.tagName === 'TEXTAREA') app.autosize(t);
  });
  document.addEventListener('keydown', (e) => {
    const d = app.contact();
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.target.dataset?.chatInput !== 'text' || !d) return;
    e.preventDefault();
    send(d, stateFor(d));
  });
  // New messages turn up while the card is open and you’re looking at it.
  setInterval(() => {
    const d = app.contact();
    if (!d || document.hidden || !document.getElementById('chats')) return;
    const st = stateFor(d);
    if (!st.busy && !st.more && Date.now() - st.at > (st.status === 'error' ? POLL_OFF : POLL)) load(d.id, st);
  }, 3000);
}
