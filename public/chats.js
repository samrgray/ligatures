// Recent Signal, iMessage and text messages with the open contact, and sending from here. They
// come live from your Mac each time (see public/mac/helper.mjs); nothing is saved on the server,
// and here only until the tab closes. Also the Mac part of Settings.

import { startRecording } from './pronounce.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FIRST = 6; // shown before “Show earlier”
const POLL = 15_000;
const TYPING_POLL = 3000;
const TYPING_AGAIN = 8000; // while you type, say so this often
const TYPING_STOPS = 6000; // this long after the last letter, you’ve stopped
const POLL_OFF = 60_000; // while the Mac can’t be reached
const PHOTO_MAX = 8 * 1024 * 1024;
const PHOTO_SIDE = 2048;
const FILE_MAX = 40 * 1024 * 1024;
const VOICE_MAX = 300; // seconds
const QUICK = ['❤️', '👍', '👎', '😂', '😮', '😢', '‼️', '❓'];
const NAMES = { signal: 'Signal', imessage: 'iMessage or text' };

let app = null; // { api, raw, icons, toast, handleError, session, contact, whenText, autosize, linked }
const people = new Map(); // contact ID → what’s loaded and typed for them
const photos = new Map(); // `${message} ${n}` → { url } | { error } | { loading }, only until the tab closes

const on = () => app.session()?.messages === 'on';
const addresses = (d) => [...d.card.phones, ...d.card.emails].map((x) => x.value.trim()).filter(Boolean);

function stateFor(d) {
  const key = addresses(d).join('\n').toLowerCase();
  let st = people.get(d.id);
  if (!st || st.key !== key) {
    st = { key, status: 'idle', error: '', messages: [], groups: [], group: null, threads: {}, targets: [], services: [], next: null, from: 0, shown: FIRST, older: false, at: 0, more: false, drafts: st?.drafts ?? {}, menu: null, target: null, extras: {}, typists: [], typed: null, typingAt: 0 };
    people.set(d.id, st);
  }
  return st;
}

/** What you’re writing: to them (`one`), or in one of the groups. A conversation on its own keeps its own. */
const draftFor = (st, key) => (st.drafts[(key === 'one' && only()?.id) || key] ??= { text: '', reply: null, photo: null, edit: null, kept: '', busy: false, request: null });
/** The conversation showing on its own, from the Messages page, or null on a card. Without an `id` it’s everything with that person. */
const only = () => app.thread?.() ?? null;
/** The threads one conversation is made of: Messages can keep one each for iMessage, SMS and RCS. */
const threadsOf = (t) => t.chats ?? [t.id];
const inChat = (t) => (m) => threadsOf(t).some((id) => m.id.startsWith(`${id} `));
/** What to show of a conversation made of several threads: nothing older than where one of them stops, so there are no gaps. */
function whole(st, t) {
  const list = st.messages.filter(inChat(t));
  if (threadsOf(t).length < 2) return list;
  const from = Math.max(0, ...threadsOf(t).filter((id) => pageHas(st.next, [id])).map((id) => Math.min(...st.messages.filter((m) => m.id.startsWith(`${id} `)).map((m) => m.at), Infinity)).map((at) => (at === Infinity ? st.from : at)));
  return list.filter((m) => m.at >= from);
}
/** Where a message to them goes: always the conversation on show, if there’s one on its own. */
const sendsTo = (st) => {
  const t = only();
  return t?.id && !t.group ? t.target : (st.target ?? st.targets[0]?.id);
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const said = (m) => [m.text, ...m.attachments.map(cap)].filter(Boolean).join(' · ');

/** (503) 555-0142 for US numbers; others as they are. */
const pretty = (a) => a.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');

const visible = (st) => st.messages.filter((m) => m.at >= st.from);

function targetLabel(t, all) {
  const same = all.filter((x) => x.service === t.service);
  return same.length > 1 ? `${NAMES[t.service]}, ${pretty(t.address)}` : NAMES[t.service];
}

/** A photo in a message, or its name until it’s here. */
function photo(m, n) {
  const p = photos.get(`${m.id} ${n}`);
  if (p?.url) return `<a class="chat-photo" href="${p.url}" target="_blank" rel="noopener" aria-label="Open photo"><img src="${p.url}" alt="Photo"></a>`;
  return `<span class="chat-attached"${p ? '' : ` data-chat-photo="${esc(m.id)}" data-n="${n}"`}>${p?.error ? `Photo didn’t load. ${esc(p.error)}` : 'Photo'}</span>`;
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** A voice message, video or other file. It comes from the Mac when you ask for it. */
function file(m, f) {
  const key = `${m.id} ${f.n}`;
  const p = photos.get(key);
  const what = { voice: 'Voice message', audio: 'Audio', video: 'Video', file: f.name || 'File' }[f.kind];
  if (p?.url && f.kind !== 'file') return `<${f.kind === 'video' ? 'video playsinline' : 'audio'} class="chat-media" controls src="${p.url}" data-media="${esc(key)}" aria-label="${what}"></${f.kind === 'video' ? 'video' : 'audio'}>`;
  const more = f.duration ? clock(f.duration) : f.size ? sizeText(f.size) : '';
  return `<button type="button" class="chat-file" data-chat="file" data-id="${esc(m.id)}" data-n="${f.n}"${p?.loading ? ' disabled' : ''}>${f.kind === 'file' ? '' : '<span aria-hidden="true">▶</span> '}${esc(what)}${p?.loading ? ' · Loading…' : p?.error ? ` · ${esc(p.error)}` : more ? ` · ${more}` : ''}</button>`;
}

function menu(m) {
  const now = Date.now();
  const button = (act, label) => `<button type="button" class="link" data-chat="${act}" data-id="${esc(m.id)}">${label}</button>`;
  const emoji = m.can.emoji ? QUICK.filter((e) => m.can.emoji.includes(e)) : QUICK;
  const mine = new Set((m.reactions ?? []).filter((r) => r.mine).map((r) => r.emoji));
  return `<div class="chat-menu">
      ${m.can.react ? `<div class="chat-emoji" role="group" aria-label="React">${emoji.map((e) => `<button type="button" data-chat="react" data-id="${esc(m.id)}" data-emoji="${e}" aria-pressed="${mine.has(e)}">${e}</button>`).join('')}${m.can.emoji ? '' : `<input data-chat-emoji="${esc(m.id)}" aria-label="Another emoji" placeholder="Other" maxlength="20" autocomplete="off">`}</div>` : ''}
      <div class="chat-acts">${m.can.reply ? button('reply', 'Reply') : ''}${m.text ? button('copy', 'Copy') : ''}${m.can.editUntil > now ? button('edit', 'Edit') : ''}${m.can.unsendUntil > now ? button('unsend', 'Unsend') : ''}</div>
    </div>`;
}

function bubbles(st, list, sender = false) {
  let day = '';
  let service = '';
  // Only the latest one they’ve read says so, as in Messages.
  const read = list.findLast((m) => m.seen)?.id;
  return list
    .map((m, i) => {
      const [d, time] = app.whenParts(m.at);
      const head = d !== day || m.service !== service;
      day = d;
      service = m.service;
      const following = list[i + 1];
      const last = !following || following.direction !== m.direction || following.at - m.at > 10 * 60_000 || following.service !== m.service || following.sender !== m.sender;
      const first = sender && m.sender && (head || list[i - 1].sender !== m.sender || list[i - 1].direction !== 'in');
      const shows = new Set([...(m.photos ?? []), ...(m.files ?? []).map((f) => f.n)]);
      const labels = m.attachments.filter((_, n) => !shows.has(n));
      const what = (m.photos ?? []).map((n) => photo(m, n)).join('') + (m.files ?? []).map((f) => file(m, f)).join('') + (labels.length ? `<span class="chat-attached">${esc(labels.map(cap).join(', '))}</span>` : '');
      const status = m.status === 'failed' ? '<span class="chat-failed">Not sent</span>' : m.status === 'sending' ? 'Sending…' : '';
      const quote = m.reply ? `<span class="chat-quote">${m.reply.text ? `${esc(m.reply.mine ? 'You' : m.reply.sender || 'Them')}: ${esc(m.reply.text)}` : 'A message from earlier'}</span>` : '';
      const reactions = m.reactions?.length
        ? `<div class="chat-reactions">${m.reactions.map((x) => `<button type="button" data-chat="react" data-id="${esc(m.id)}" data-emoji="${esc(x.emoji)}" aria-pressed="${x.mine}" title="${x.mine ? 'Remove your reaction' : 'React with this'}"${m.can?.react ? '' : ' disabled'}>${esc(x.emoji)}${x.count > 1 ? ` ${x.count}` : ''}</button>`).join('')}</div>`
        : '';
      const more = m.can && (m.can.reply || m.can.react || m.text) ? `<button type="button" class="chat-more" data-chat="menu" data-id="${esc(m.id)}" aria-expanded="${st.menu === m.id}" aria-label="Reply, react and more" title="Reply, react and more">${app.icons.more}</button>` : '';
      const under = [status || (last || m.id === read || m.edited ? esc(time) : ''), m.edited ? 'Edited' : '', m.id === read ? 'Read' : ''].filter(Boolean).join(' · ');
      return `${head ? `<li class="chat-day">${esc(d)} · ${esc(NAMES[m.service])}</li>` : ''}<li class="chat ${m.direction}${st.found === m.id ? ' found' : ''}" data-mid="${esc(m.id)}">
          ${first ? `<div class="chat-sender">${esc(m.sender)}</div>` : ''}
          <div class="chat-line"><div class="chat-bubble"><span class="sr-only">${m.direction === 'out' ? 'You' : 'Them'}: </span>${quote}${app.linked(m.text)}${what}</div>${more}</div>
          ${reactions}${st.menu === m.id ? menu(m) : ''}
          ${under ? `<div class="chat-when">${under}</div>` : ''}
        </li>`;
    })
    .join('');
}

// The times Signal itself offers.
const TIMES = [[0, 'Off'], [30, '30 seconds'], [300, '5 minutes'], [3600, '1 hour'], [28_800, '8 hours'], [86_400, '1 day'], [604_800, '1 week'], [2_419_200, '4 weeks']];

const chatOf = (where) => (where.target ?? where.id).replace(/^chat /, '');

/** Disappearing messages, where they can be set. `where` has the timer: a target or a group. */
function expiry(where) {
  const t = where?.timer;
  if (!t) return '';
  const times = TIMES.filter(([s]) => !s || !t.allowed || t.allowed.includes(s));
  if (!times.some(([s]) => s === t.expires)) times.push([t.expires, 'Custom']);
  return `<label class="mail-note chat-expiry">Disappearing messages <select data-chat-expiry="${esc(chatOf(where))}"${where.saving ? ' disabled' : ''}>${times.map(([s, label]) => `<option value="${s}"${s === t.expires ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;
}

async function expire(d, st, chat, seconds) {
  const all = [...st.targets, ...st.groups].filter((x) => x.timer && chatOf(x) === chat);
  const before = all[0]?.timer.expires;
  for (const x of all) Object.assign(x, { saving: true, timer: { ...x.timer, expires: seconds } });
  redraw(d.id);
  try {
    await app.api('/chats/expire', { method: 'POST', body: { contactId: d.id, chat, seconds } });
  } catch (e) {
    for (const x of all) x.timer = { ...x.timer, expires: before };
    app.handleError(e);
  }
  for (const x of all) x.saving = false;
  redraw(d.id);
}

/** Where you write. `via` is what goes beside the Send button. */
function composer(st, key, label, via) {
  const f = draftFor(st, key);
  const off = f.busy ? ' disabled' : '';
  const about = f.edit
    ? '<div class="chat-about"><span>Editing your message</span><button type="button" class="link" data-chat="cancel-edit">Cancel</button></div>'
    : f.reply
      ? `<div class="chat-about"><span class="chat-quote">${esc(f.reply.direction === 'out' ? 'You' : f.reply.sender || 'Them')}: ${esc(said(f.reply))}</span><button type="button" class="link" data-chat="cancel-reply"${off}>Cancel reply</button></div>`
      : '';
  return `<div class="mail-form chat-form" data-chat-key="${esc(key)}">
        ${about}
        ${f.photo && !f.edit ? `<div class="chat-about">${f.photo.kind === 'photo' ? `<img src="${f.photo.url}" alt="Photo to send">` : f.photo.kind === 'voice' ? `<audio class="chat-media" controls src="${f.photo.url}" aria-label="Voice message to send"></audio>` : `<span>${esc(f.photo.name)} <span class="mail-note">${sizeText(f.photo.blob.size)}</span></span>`}<button type="button" class="link" data-chat="remove-photo"${off}>Remove</button></div>` : ''}
        <textarea ${key === 'one' ? 'id="chat-text" ' : ''}data-chat-input="text" rows="1" aria-label="Message" placeholder="${esc(label)}"${off}>${esc(f.text)}</textarea>
        <div class="mail-actions">${via}<span class="grow"></span>${f.edit ? '' : f.recording ? `<button type="button" class="btn" data-chat="record-cancel">Cancel</button><button type="button" class="btn chat-rec" data-chat="record-stop">Stop <span data-rec-time>0:00</span></button>` : `<button type="button" class="btn" data-chat="record"${off}>Record</button><label class="btn chat-add${f.busy ? ' off' : ''}">Attach<input type="file" data-chat-file${off}></label>`}<button type="button" class="btn primary" data-chat="send"${f.recording ? ' disabled' : off}>${f.busy ? (f.edit ? 'Saving…' : 'Sending…') : f.edit ? 'Save' : 'Send'}</button></div>
      </div>`;
}

/** The groups they’re in with you: when you last wrote there and what it said. Opens to the latest. */
function groups(st) {
  if (!st.groups.length) return '';
  return `<h3 class="chat-groups-h">In groups with them</h3><ul class="mail-list">${st.groups
    .map((g) => {
      const open = st.group === g.id;
      const m = g.message;
      const thread = st.threads[g.id];
      return `<li class="mail-row">
        <button type="button" class="mail-head" data-chat="group" data-id="${esc(g.id)}" aria-expanded="${open}">
          <span class="mail-top"><span class="mail-who">${esc(g.name || 'Group')}</span><span class="mail-when">${esc(app.whenText(m.at))}</span></span>
          <span class="mail-note">${esc(NAMES[g.service])} · ${g.count} people</span>
          ${open ? '' : `<span class="mail-snippet">${esc(m.direction === 'out' ? 'You' : m.sender || 'Someone')}: ${esc(said(m))}</span>`}
        </button>
        ${open ? (thread?.messages ? `${thread.next ? `<div><button type="button" class="link" data-chat="group-more"${thread.more ? ' disabled' : ''}>${thread.more ? 'Loading…' : 'Show earlier'}</button></div>` : ''}<ul class="chat-list">${bubbles(st, [...thread.messages].reverse(), true)}</ul>${g.target ? composer(st, g.id, `Message ${g.name || 'the group'}`, `<span class="mail-note chat-via">Goes to everyone in the group</span>`) + expiry(g) : ''}` : `<p class="mail-note${thread?.error ? ' error' : ''}">${esc(thread?.error ?? 'Loading…')}</p>`) : ''}
      </li>`;
    })
    .join('')}</ul>`;
}

function inner(d) {
  const st = stateFor(d);
  const head = '<p class="mail-note">Signal, iMessage and texts, live from your Mac. Ligatures doesn’t keep a copy.</p>';
  const list = visible(st);
  const loading = st.status === 'idle' || st.status === 'loading';
  const more = list.length > st.shown || st.next;
  const note = st.status === 'error'
    ? `<p class="mail-note error">${esc(st.error)} <button type="button" class="link" data-chat="retry">Try again</button></p>`
    : !list.length ? `<p class="mail-note">${loading ? 'Loading…' : st.targets.length || st.next ? 'No recent messages with them.' : 'No way to message them from your Mac. They need a phone number, and Signal or Messages connected in Beeper.'}</p>` : '';
  const target = st.targets.find((t) => t.id === st.target) ?? st.targets[0];
  const off = draftFor(st, 'one').busy ? ' disabled' : '';
  const via = st.targets.length > 1
    ? `<select data-chat-input="target" aria-label="Send with"${off}>${st.targets.map((t) => `<option value="${esc(t.id)}"${t === target ? ' selected' : ''}>${esc(targetLabel(t, st.targets))}</option>`).join('')}</select>`
    : target ? `<span class="mail-note chat-via">${esc(NAMES[target.service])}</span>` : '';
  const form = target ? composer(st, 'one', target.existing ? 'Message' : 'Start a conversation', via) + expiry(target) : '';
  return `${head}
    ${more && !loading ? `<div><button type="button" class="link" data-chat="more"${st.more ? ' disabled' : ''}>${st.more ? 'Loading…' : 'Show earlier'}</button></div>` : ''}
    ${list.length ? `<ul class="chat-list">${bubbles(st, list.slice(0, st.shown).reverse())}</ul>` : ''}
    ${st.typists.length ? `<p class="mail-note chat-typing">Typing on ${esc(st.typists.map((s) => (s === 'signal' ? 'Signal' : 'iMessage')).join(' and '))}…</p>` : ''}
    ${note}
    ${form}
    ${groups(st)}`;
}

/** One conversation filling the panel: the latest at the bottom, above where you write. */
function alone(d, st, t) {
  const from = t.group ? st.threads[t.id] : st;
  const list = t.group ? from?.messages ?? [] : t.id ? whole(st, t) : visible(st).slice(0, st.shown);
  const error = t.group ? from?.error : st.status === 'error' ? st.error : '';
  const loading = t.group ? !from : st.status === 'idle' || st.status === 'loading';
  const earlier = t.group ? from?.next : t.id ? pageHas(st.next, threadsOf(t)) : visible(st).length > st.shown || st.next;
  const to = t.group ? st.groups.find((g) => g.id === t.id) ?? t : st.targets.find((x) => x.id === sendsTo(st)) ?? (t.id ? null : st.targets[0]);
  const typists = t.group ? [] : st.typists.filter((s) => !t.service || s === t.service);
  const off = draftFor(st, 'one').busy ? ' disabled' : '';
  const via = t.group
    ? '<span class="mail-note chat-via">Goes to everyone in the group</span>'
    : !t.id && st.targets.length > 1
      ? `<select data-chat-input="target" aria-label="Send with"${off}>${st.targets.map((x) => `<option value="${esc(x.id)}"${x === to ? ' selected' : ''}>${esc(targetLabel(x, st.targets))}</option>`).join('')}</select>`
      : to ? `<span class="mail-note chat-via">${esc(NAMES[to.service])}</span>` : '';
  const form = to && (!t.group || to.target) ? composer(st, t.group ? t.id : 'one', 'Message', via) + expiry(to) : '';
  const note = error
    ? `<p class="mail-note error">${esc(error)} <button type="button" class="link" data-chat="retry">Try again</button></p>`
    : loading ? '<p class="mail-note">Loading…</p>'
      : !form ? `<p class="mail-note">${t.id ? 'You can’t write in this conversation from here.' : 'No way to message them from your Mac. They need a phone number, and Signal or Messages connected in Beeper.'}</p>`
        : !list.length ? '<p class="mail-note">No recent messages.</p>' : '';
  const busy = t.group ? from?.more : st.more;
  return `<div class="thread-scroll" tabindex="-1">
      ${earlier && !loading ? `<div class="thread-more"><button type="button" class="link" data-chat="${t.group ? 'group-more' : 'more'}"${busy ? ' disabled' : ''}>${busy ? 'Loading…' : 'Show earlier'}</button></div>` : ''}
      ${list.length ? `<ul class="chat-list">${bubbles(st, [...list].reverse(), !!t.group)}</ul>` : ''}
      ${typists.length ? `<p class="mail-note chat-typing">Typing on ${esc(typists.map((s) => (s === 'signal' ? 'Signal' : 'iMessage')).join(' and '))}…</p>` : ''}
      ${note}
    </div>${form ? `<div class="thread-foot">${form}</div>` : ''}`;
}

/** Whether there’s more of one conversation in the next page, which covers all of theirs. */
function pageHas(next, ids) {
  try {
    const left = next && JSON.parse(next);
    return !!left && ids.some((id) => id in left);
  } catch {
    return !!next;
  }
}

/** Just a conversation, for the Messages page. */
export function chatAlone(d) {
  atEnd = true;
  return `<section class="mail chats alone" id="chats" aria-label="Messages">${alone(d, stateFor(d), only())}</section>`;
}

/** What’s drawn isn’t what’s showing now: it’s sliding out of view, or about to be replaced. */
const stale = (el) => el.classList.contains('alone') !== !!only();

let atEnd = true; // whether the latest message is in view, and should stay there

const toEnd = () => {
  const el = document.querySelector('#chats > .thread-scroll');
  if (el && atEnd) el.scrollTop = el.scrollHeight;
};

/** Where you are in a conversation, to go back to once it’s redrawn: a message, and how far down it is. */
function placeIn(el) {
  const box = el.querySelector(':scope > .thread-scroll');
  if (!box || atEnd) return toEnd;
  const top = box.getBoundingClientRect().top;
  const first = [...box.querySelectorAll('[data-mid]')].find((x) => x.getBoundingClientRect().bottom > top);
  const was = first ? first.getBoundingClientRect().top - top : box.scrollTop;
  return () => {
    const again = el.querySelector(':scope > .thread-scroll');
    const same = first && again?.querySelector(`[data-mid="${CSS.escape(first.dataset.mid)}"]`);
    if (same) again.scrollTop += same.getBoundingClientRect().top - again.getBoundingClientRect().top - was;
    else if (again) again.scrollTop = was;
  };
}

/** Whether a contact’s card has messages: only once a Mac is connected. */
export const hasChats = (d) => on() && addresses(d).length > 0;

/** Messages on a contact’s card, in its Messages tab. */
export function chatsSection(d) {
  const st = stateFor(d);
  if (st.alone) Object.assign(st, { alone: false, group: null, found: null }); // back from its own view
  return `<section class="own mail chats" id="chats" aria-label="Messages">${inner(d)}</section>`;
}

/** Redraw just this section, keeping your place in what you’re typing. */
function redraw(id) {
  const d = app.contact();
  const el = document.getElementById('chats');
  if (!el || d?.id !== id || stale(el)) return;
  const html = only() ? alone(d, stateFor(d), only()) : inner(d);
  if (el.dataset.drawn === html) return; // nothing new: leave selections and menus alone
  const back = placeIn(el);
  const a = document.activeElement;
  // The same box again: which one, and whose.
  const again = el.contains(a) && (a.dataset.chatInput ? `[data-chat-key="${CSS.escape(a.closest('[data-chat-key]').dataset.chatKey)}"] [data-chat-input="${a.dataset.chatInput}"]` : a.dataset.chatEmoji ? `[data-chat-emoji="${CSS.escape(a.dataset.chatEmoji)}"]` : a.dataset.chat && a.dataset.id ? `[data-chat="${a.dataset.chat}"][data-id="${CSS.escape(a.dataset.id)}"]` : null);
  const place = again && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
  const typed = again && a.dataset.chatEmoji ? a.value : null;
  // Whatever’s playing carries on.
  const playing = [...el.querySelectorAll('[data-media]')].filter((x) => !x.paused || x.currentTime);
  el.innerHTML = html;
  el.dataset.drawn = html;
  for (const x of playing) el.querySelector(`[data-media="${CSS.escape(x.dataset.media)}"]`)?.replaceWith(x);
  size(el);
  back();
  fetchPhotos(id);
  if (again) {
    const b = el.querySelector(again);
    if (b && typed != null) b.value = typed;
    b?.focus({ preventScroll: true });
    if (place && b) b.setSelectionRange(...place);
  }
}

const size = (el) => el.querySelectorAll('textarea').forEach((t) => app.autosize(t));

/* Typing, both ways, if you’ve turned on those extras for the Mac. `st.typed` is what they’ve been shown. */

const shows = (st, target) => st.extras[st.targets.find((t) => t.id === target)?.service];

async function typing(d, st, target, on) {
  st.typingAt = Date.now();
  if (target) st.typed = on ? { target, at: Date.now(), last: st.typed?.last ?? Date.now() } : null;
  try {
    const { typing: now } = await app.api('/chats/typing', { method: 'POST', body: { contactId: d.id, target, on } });
    if (String(now) === String(st.typists)) return;
    st.typists = now;
    redraw(d.id);
  } catch {
    /* only a nicety: the messages themselves say when the Mac is out of reach */
  }
}

/** As you write to them. Not in groups, which the extras can’t match up. */
function wrote(d, st, key, text) {
  if (key !== 'one' || draftFor(st, key).edit) return;
  const target = sendsTo(st);
  if (st.typed && (st.typed.target !== target || !text.trim())) typing(d, st, st.typed.target, false);
  if (!text.trim() || !shows(st, target)) return;
  if (!st.typed || Date.now() - st.typed.at > TYPING_AGAIN) typing(d, st, target, true);
  if (st.typed) st.typed.last = Date.now();
}

/** Every few seconds: have they started or stopped, and have you? */
function typingTick() {
  for (const [id, st] of people) if (st.typed && (Date.now() - st.typed.last > TYPING_STOPS || app.contact()?.id !== id)) typing({ id }, st, st.typed.target, false);
  const d = app.contact();
  if (!d || document.hidden || !document.getElementById('chats')) return;
  const st = stateFor(d);
  if (Object.values(st.extras).some(Boolean) && Date.now() - st.typingAt >= TYPING_POLL) typing(d, st);
}

let fetchingPhotos = false;

/** Loads the photos on show, a few at a time. */
async function fetchPhotos(id) {
  if (fetchingPhotos) return;
  fetchingPhotos = true;
  try {
    for (;;) {
      const next = [...document.querySelectorAll('#chats [data-chat-photo]')].slice(-3);
      if (!next.length || app.contact()?.id !== id) break;
      await Promise.all(next.map(async (el) => {
        const key = `${el.dataset.chatPhoto} ${el.dataset.n}`;
        photos.set(key, { loading: true });
        try {
          const blob = await app.raw(`/chats/photo?contact=${encodeURIComponent(id)}&message=${encodeURIComponent(el.dataset.chatPhoto)}&n=${el.dataset.n}`);
          photos.set(key, { url: URL.createObjectURL(blob) });
        } catch (e) {
          // Try again later if the Mac was out of reach.
          if (e.code === 'gone' || e.code === 'no_photo' || e.code === 'demo') photos.set(key, { error: e.message });
          else setTimeout(() => photos.get(key)?.url || photos.delete(key), 60_000);
        }
      }));
      while (photos.size > 150) {
        const [key, p] = photos.entries().next().value;
        if (p.url) URL.revokeObjectURL(p.url);
        photos.delete(key);
      }
      redraw(id);
    }
  } finally {
    fetchingPhotos = false;
  }
}

/** Called after the card is drawn. */
export function chatsShown(d) {
  const el = document.getElementById('chats');
  if (!el || !d) return;
  size(el);
  toEnd();
  fetchPhotos(d.id);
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
    Object.assign(st, { status: 'ready', groups: withExtra(r.groups ?? [], st.extra), targets: r.targets, services: r.services, extras: r.typing ?? {}, error: '' });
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
    const r = await app.api(`/chats/group?contact=${encodeURIComponent(id)}&group=${encodeURIComponent(group)}`);
    const had = st.threads[group];
    // Older ones you loaded stay, unless so long has passed that there could be a gap.
    if (had?.older && Date.now() - had.at < 10 * 60_000 && r.messages.length) {
      const fresh = new Set(r.messages.map((m) => m.id));
      const oldest = r.messages.at(-1).at;
      had.messages = [...r.messages, ...had.messages.filter((m) => m.at <= oldest && !fresh.has(m.id))];
      had.at = Date.now();
    } else st.threads[group] = { ...r, at: Date.now() };
  } catch (e) {
    if (!st.threads[group]?.messages) st.threads[group] = { error: e.message };
  }
  redraw(id);
}

async function olderInGroup(id, st) {
  const t = st.threads[st.group];
  if (!t?.next || t.more) return;
  t.more = true;
  redraw(id);
  try {
    const r = await app.api(`/chats/group?contact=${encodeURIComponent(id)}&group=${encodeURIComponent(st.group)}&page=${encodeURIComponent(t.next)}`);
    const have = new Set(t.messages.map((m) => m.id));
    Object.assign(t, { messages: [...t.messages, ...r.messages.filter((m) => !have.has(m.id))], next: r.next, older: true });
  } catch (e) {
    app.handleError(e);
  }
  t.more = false;
  redraw(id);
}

/** Goes back through a conversation to a message a search found. */
async function goTo(d, st, id) {
  st.found = id;
  const loaded = () => (st.group ? st.threads[st.group]?.messages : st.messages)?.some((m) => m.id === id);
  for (let i = 0; i < 25 && !loaded() && app.contact()?.id === d.id; i++) {
    if (st.group ? !st.threads[st.group]?.next : !st.next) break;
    await (st.group ? olderInGroup(d.id, st) : only()?.id ? page(d.id, st) : more(d.id, st));
  }
  if (!st.group) st.shown = Math.max(st.shown, visible(st).findIndex((m) => m.id === id) + 3);
  atEnd = false;
  redraw(d.id);
  const el = app.contact()?.id === d.id && document.querySelector(`#chats [data-mid="${CSS.escape(id)}"]`);
  if (el) el.scrollIntoView({ block: 'center' });
  else if (app.contact()?.id === d.id) app.toast('That message is further back than Ligatures can go.');
}

/** Ready to write to someone, with the box to do it in on screen; their email when that’s all there is. */
export async function startWriting(d) {
  await stateFor(d).loading;
  if (app.contact()?.id !== d.id) return;
  const el = document.querySelector('#chats .chat-form');
  if (only()) return document.activeElement?.matches('input, textarea, select') || el?.querySelector('textarea')?.focus();
  (el ?? document.getElementById('mail'))?.scrollIntoView({ block: el ? 'end' : 'start' });
  el?.querySelector('textarea')?.focus({ preventScroll: true });
}

/** Loads the conversation that’s now showing on its own, and reads it: ready to answer, or at the message a search found. */
export async function openChat(d, g) {
  const st = stateFor(d);
  Object.assign(st, { found: null, menu: null, alone: true, group: g.group ? g.id : null });
  atEnd = !g.find;
  if (g.unread && !g.find) app.api('/chats/read', { method: 'POST', body: { contactId: d.id, chat: g.id } }).catch(() => {});
  if (!g.group) {
    redraw(d.id);
    await st.loading;
    return g.find && goTo(d, st, g.find);
  }
  st.extra = g; // cards only list the latest few
  if (!st.groups.some((x) => x.id === g.id)) st.groups = [...st.groups, g];
  redraw(d.id);
  await Promise.all([st.loading, loadGroup(d.id, st)]);
  if (g.find) return goTo(d, st, g.find);
}

async function more(id, st) {
  st.shown += 15;
  if (visible(st).length < st.shown) await page(id, st);
  redraw(id);
}

/** What came before, in all their conversations. */
async function page(id, st) {
  if (st.next && !st.more) {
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

/** Makes a photo from the phone or a camera small enough to send quickly. */
async function shrink(file) {
  if (file.type === 'image/gif') {
    if (file.size > PHOTO_MAX) throw new Error('That GIF is too big to send. The most is 8 MB.');
    return file;
  }
  let img;
  try {
    img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('That photo can’t be opened here. Try a JPEG or PNG.');
  }
  const scale = Math.min(1, PHOTO_SIDE / Math.max(img.width, img.height));
  if (scale === 1 && file.size < 1024 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return file;
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('That photo can’t be opened here.'))), 'image/jpeg', 0.85));
}

/** One attachment at a time, as these services send them. */
function attach(f, kind, blob, name = '', duration = 0) {
  if (f.photo) URL.revokeObjectURL(f.photo.url);
  f.photo = { kind, blob, name, duration, url: URL.createObjectURL(blob), id: crypto.randomUUID(), token: null };
}

let recorder = null; // { id, f, handle }: the one recording now

async function record(d, st, key) {
  const f = draftFor(st, key);
  if (f.busy || f.edit) return;
  await stopRecording(false);
  try {
    const handle = await startRecording({
      max: VOICE_MAX,
      onTick: (s) => {
        const t = document.querySelector('#chats [data-rec-time]');
        if (t) t.textContent = clock(s);
        if (app.contact()?.id !== d.id || !document.getElementById('chats')) stopRecording(false);
      },
      onAutoStop: () => stopRecording(true),
    });
    recorder = { d, f, handle };
    f.recording = true;
  } catch (e) {
    app.toast(e.message);
  }
  redraw(d.id);
}

async function stopRecording(keep) {
  if (!recorder) return;
  const { d, f, handle } = recorder;
  recorder = null;
  try {
    if (keep) {
      const r = await handle.stop();
      attach(f, 'voice', new Blob([Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0))], { type: r.type }), 'Voice message.wav', r.seconds);
    } else await handle.cancel();
  } catch (e) {
    app.toast(e.message);
  }
  f.recording = false;
  redraw(d.id);
}

/** Gets a voice message, video or file from the Mac, and plays or saves it. */
async function openFile(d, st, id, n) {
  const { m } = findMessage(st, id);
  const f = m?.files?.find((x) => x.n === n);
  if (!f) return;
  const key = `${id} ${n}`;
  photos.set(key, { loading: true });
  redraw(d.id);
  try {
    const blob = await app.raw(`/chats/file?contact=${encodeURIComponent(d.id)}&message=${encodeURIComponent(id)}&n=${n}`);
    const url = URL.createObjectURL(blob);
    if (f.kind === 'file') {
      Object.assign(document.createElement('a'), { href: url, download: f.name || 'file' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      photos.delete(key);
    } else photos.set(key, { url });
  } catch (e) {
    photos.set(key, { error: 'Couldn’t load. Try again' });
    app.handleError(e);
  }
  redraw(d.id);
  document.querySelector(`#chats [data-media="${CSS.escape(key)}"]`)?.play().catch(() => {});
}

async function addPhoto(d, st, key, file) {
  const f = draftFor(st, key);
  if (f.busy || f.edit) return;
  try {
    if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') attach(f, 'photo', await shrink(file));
    else if (file.size > FILE_MAX) throw new Error('That’s too big to send from here. The most is 40 MB.');
    else if (!file.size) throw new Error('That file is empty.');
    else attach(f, 'file', file.type ? file : new Blob([file], { type: 'application/octet-stream' }), file.name);
  } catch (e) {
    app.toast(e.message);
  }
  redraw(d.id);
  box(key)?.focus({ preventScroll: true });
}

const box = (key) => document.querySelector(`#chats [data-chat-key="${CSS.escape(key)}"] textarea`);

/** Any message on show, and the box a reply to it goes in. */
function findMessage(st, id) {
  const own = st.messages.find((m) => m.id === id);
  if (own) return { m: own, key: 'one' };
  const m = st.threads[st.group]?.messages?.find((x) => x.id === id);
  return m ? { m, key: st.group } : {};
}

const reload = (d, st, key) => (key === 'one' ? load(d.id, st) : loadGroup(d.id, st));

/** React, edit or unsend. */
async function change(d, st, m, key, action, extra = {}) {
  try {
    await app.api('/chats/change', { method: 'POST', body: { contactId: d.id, message: m.id, action, ...extra } });
    return true;
  } catch (e) {
    app.handleError(e);
    return false;
  } finally {
    await reload(d, st, key);
  }
}

async function react(d, st, id, emoji) {
  const { m, key } = findMessage(st, id);
  if (!m) return;
  const before = m.reactions ?? [];
  const had = before.find((r) => r.emoji === emoji)?.mine;
  // Show it at once. You get one reaction each, so a new one takes the old one’s place.
  m.reactions = before.map((r) => (r.mine ? { ...r, mine: false, count: r.count - 1 } : r)).filter((r) => r.count);
  if (!had) {
    const same = m.reactions.find((r) => r.emoji === emoji);
    if (same) Object.assign(same, { mine: true, count: same.count + 1 });
    else m.reactions.push({ emoji, count: 1, mine: true });
  }
  st.menu = null;
  redraw(d.id);
  if (!(await change(d, st, m, key, had ? 'unreact' : 'react', { emoji })) && m.reactions) redraw(d.id);
}

function stopEditing(f) {
  Object.assign(f, { edit: null, text: f.kept, kept: '' });
}

async function send(d, st, key) {
  const f = draftFor(st, key);
  const text = f.text.trim();
  if (f.busy) return;
  if (!text && (!f.photo || f.edit)) return box(key)?.focus();
  if (f.edit) {
    f.busy = true;
    redraw(d.id);
    const done = text === f.edit.text || (await change(d, st, f.edit, key, 'edit', { text }));
    f.busy = false;
    if (done) stopEditing(f);
    return redraw(d.id);
  }
  const target = key === 'one' ? (f.reply && threadOf(st, f.reply)) || sendsTo(st) : st.groups.find((g) => g.id === key)?.target;
  if (!target) return;
  // A reply belongs to one conversation, so it goes there whichever is picked.
  const replyTo = f.reply?.id;
  st.typed = null; // the message itself ends it
  // If the connection drops, trying again reuses the same request, so it can’t send twice.
  const same = [target, text, f.photo?.id, replyTo].join('\n');
  if (f.request?.same !== same) f.request = { same, id: crypto.randomUUID() };
  f.busy = true;
  redraw(d.id);
  try {
    for (let i = 0; ; i++) {
      if (f.photo && !f.photo.token) {
        const p = f.photo;
        const about = p.kind === 'voice' ? `&voice=1&duration=${p.duration}` : '';
        p.token = (await app.raw(p.kind === 'photo' ? '/chats/photo' : `/chats/file?name=${encodeURIComponent(p.name)}${about}`, p.blob)).photo;
      }
      try {
        await app.api('/chats/send', { method: 'POST', body: { contactId: d.id, requestId: f.request.id, target, text, photo: f.photo?.token, replyTo } });
        break;
      } catch (e) {
        // The Mac has forgotten the photo (it restarted, say), and sent nothing: give it again.
        if (e.code !== 'photo_gone' || i) throw e;
        f.photo.token = null;
      }
    }
    if (f.photo) URL.revokeObjectURL(f.photo.url);
    Object.assign(f, { text: '', photo: null, reply: null, request: null });
  } catch (e) {
    if (e.code) f.request = null; // the server answered, so another try is a new message
    app.handleError(e); // what you wrote is still there
  }
  f.busy = false;
  redraw(d.id);
  await reload(d, st, key);
  // A brand-new conversation: carry on in it.
  if (!f.text) box(key)?.focus({ preventScroll: true });
}

/* Settings ----------------------------------------------------------------------------------- */

// `extra` is the extra whose steps are open (attachments, or typing on signal or imessage), and `turningOff` which steps those are.
const mac = { info: null, command: '', extra: null, turningOff: false, error: '', timer: null };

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
    }</div>${m?.outdated ? updateSteps(m) : ''}${m ? attachmentsRow(m, row) + typingRows(m, row) : setup}`;
}

const updateSteps = (m) => {
  const command = `curl -fsSL ${location.origin}/mac/update.sh | bash`;
  return `<div class="mac-extra"><p><b>The helper on ${esc(m.name)} needs an update.</b> Paste this into Terminal on that Mac. It stays connected.</p>
    <div class="mac-command"><code>${esc(command)}</code><button type="button" class="btn" data-mac="copy-extra" data-command="${esc(command)}">Copy</button></div></div>`;
};

const copyable = (command) => `<div class="mac-command"><code>${esc(command)}</code><button type="button" class="btn" data-mac="copy-extra" data-command="${esc(command)}">Copy</button></div>`;
const unreachable = (m) => (m.online ? '' : `<p><b>${esc(m.name)} isn’t reachable right now.</b> Wake it and check that it’s online before you start.</p>`);

/** Photos and files from iMessage: a small program on the Mac opens them, once you’ve allowed it there. */
function attachmentsRow(m, row) {
  const is = m.attachments;
  const open = mac.extra === 'attachments';
  const off = open && mac.turningOff;
  const state = !m.online ? 'Can’t check while the Mac is out of reach' : !is ? (m.outdated ? 'Off' : 'Couldn’t check just now') : is === 'on' ? 'On' : is === 'off' ? 'Off' : is === 'denied' ? 'Waiting for you to allow it on the Mac' : 'On, but not working right now';
  const command = `curl -fsSL ${location.origin}/mac/attachments.sh | bash${off ? ' -s -- off' : ''}`;
  const about = !open ? '' : `<div class="mac-extra" id="mac-extra">${unreachable(m)}${
    off
      ? `<p>Paste this into Terminal on the Mac.</p>${copyable(command)}<p>Then, in System Settings, Privacy &amp; Security, Full Disk Access, select Ligatures Attachments and press −.</p>`
      : `<p>macOS keeps Messages’ files private, and Beeper won’t pass them on. This installs a small program, Ligatures Attachments, that does. You allow it yourself, in System Settings.</p>
         <p><b>What macOS allows:</b> Full Disk Access, which covers every file in your account. macOS has nothing narrower for Messages.</p>
         <p><b>What the program does with it:</b> opens one photo or file at a time from Messages’ Attachments folder, when Ligatures asks. Before opening anything, it has macOS lock it out of everything else: other files, your message database, and the internet. <a href="https://github.com/samrgray/ligatures/blob/main/mac-reader/reader.c" target="_blank" rel="noopener noreferrer">Its source</a> is short.</p>
         <p><b>What’s left:</b> other software running in your account on that Mac could ask it for an attachment too, if it knew exactly where the file was.</p>
         <p>Paste this into Terminal on the Mac, and follow the two steps it shows.</p>${copyable(command)}`
  }</div>`;
  return `<h4>iMessage Photos and Files</h4><p>Optional. Text messages need it too. Signal doesn’t.</p>
    <div class="set-group">${row('Photos and files', state, `<button type="button" class="btn" data-mac="extra" data-extra="attachments" aria-expanded="${open}"${open ? ' aria-controls="mac-extra"' : ''}>${open ? 'Hide Steps' : is === 'on' ? 'Turn Off…' : 'Set Up…'}</button>`)}${about}</div>`;
}

const PROTECTIONS = `<p>This uses <a href="https://docs.bluebubbles.app" target="_blank" rel="noopener noreferrer">BlueBubbles</a>, a free app that puts its own code inside Messages. macOS blocks that, so two protections have to be off, for as long as you use it:</p>
  <ul>
    <li><b>System Integrity Protection</b> keeps software, even with your administrator password, from changing macOS or getting inside Apple’s apps.</li>
    <li><b>Library Validation</b> makes apps load only code signed by their own developer or Apple.</li>
  </ul>
  <p>With both off, malicious software that gets onto this Mac can go much deeper, and is harder to find and remove. This Mac holds your Signal, iMessage and text history, and the keys to send as you. Apple says to turn System Integrity Protection off only briefly, and that leaving it off <a href="https://developer.apple.com/documentation/security/disabling-and-enabling-system-integrity-protection" target="_blank" rel="noopener noreferrer">“leaves your computer vulnerable to malicious code.”</a> iPhone and iPad apps also stop working on an Apple silicon Mac. If you do this, use a Mac that does little else.</p>
  <p>It may still not work: some recent versions of macOS refuse typing even with both off.</p>`;

/** The two optional extras. Each has its own switch, on the Mac itself. */
function typingRows(m, row) {
  const state = (s) => (!m.online ? 'Can’t check while the Mac is out of reach' : !m.typing ? 'Couldn’t check just now' : !(s in m.typing) ? 'Off' : m.typing[s] ? 'On' : 'On, but not working right now');
  const s = mac.extra === 'attachments' ? null : mac.extra;
  const off = mac.turningOff;
  const command = s && `curl -fsSL ${location.origin}/mac/typing.sh | bash -s -- ${s}${off ? ' off' : ''}`;
  const run = `<div class="mac-command"><code>${esc(command)}</code><button type="button" class="btn" data-mac="copy-extra" data-command="${esc(command)}">Copy</button></div>`;
  const restore = `<ol class="mac-steps">
      <li>In Terminal: <code>sudo defaults delete /Library/Preferences/com.apple.security.libraryvalidation.plist DisableLibraryValidation</code></li>
      <li>Shut down and start in Recovery. On Apple silicon, hold the power button until startup options appear, then choose Options. On Intel, turn it on and hold Command-R.</li>
      <li>In Utilities, open Terminal and type <code>csrutil enable</code>, then restart.</li>
      <li>In Terminal, <code>csrutil status</code> should now say “enabled”.</li>
    </ol>`;
  const about = !s ? '' : `<div class="mac-extra" id="mac-extra">${m.online ? '' : `<p><b>${esc(m.name)} isn’t reachable right now.</b> Wake it and check that it’s online before you start.</p>`}${
    off
      ? `<p>Paste this into Terminal on the Mac.</p>${run}${s === 'imessage' ? `<p>Then turn the Mac’s protections back on:</p>${restore}` : '<p>Then, in Signal on your phone, open Settings, Linked devices, and remove “Ligatures typing”.</p>'}`
      : s === 'signal'
        ? `<p>This links one more device to your Signal account, using <a href="https://github.com/AsamK/signal-cli" target="_blank" rel="noopener noreferrer">signal-cli</a>, a free tool that isn’t made by Signal. It receives your messages, as every linked device does, but the helper keeps only who’s typing. It doesn’t change your Mac’s security.</p>
           <p>It works on Intel and Apple silicon, and downloads about 180 MB. You need your phone to scan a code. Paste this into Terminal on the Mac. If typing stops showing after a few months, paste it again to update signal-cli.</p>${run}`
        : `${PROTECTIONS}
           <p>To go ahead, follow <a href="https://docs.bluebubbles.app/private-api/installation" target="_blank" rel="noopener noreferrer">BlueBubbles’ steps</a> to turn both off and its Private API on. Skip its options for reaching the server from the internet. Then paste this into Terminal on the Mac.</p>${run}
           <p>To turn both protections back on later:</p>${restore}`
  }</div>`;
  // The steps open right under the button that shows them.
  const line = (x, name) => row(name, state(x), `<button type="button" class="btn" data-mac="extra" data-extra="${x}" aria-expanded="${s === x}"${s === x ? ' aria-controls="mac-extra"' : ''}>${s === x ? 'Hide Steps' : x in (m.typing ?? {}) ? 'Turn Off…' : 'Set Up…'}</button>`) + (s === x ? about : '');
  return `<h4>Typing Indicators</h4><p>Optional. Shows when someone is typing to you, and shows them when you are. Beeper doesn’t offer this, so each needs something extra on the Mac. For conversations with one person, not groups.</p>
    <div class="set-group">${line('signal', 'Signal')}${line('imessage', 'iMessage')}</div>`;
}

const gently = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

const macDraw = () => {
  const el = document.getElementById('mac-settings');
  const html = macInner();
  if (el && el.dataset.drawn !== html) Object.assign(el, { innerHTML: html }).dataset.drawn = html;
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
    const typing = mac.info.mac?.typing;
    if (mac.extra === 'attachments' && mac.info.mac?.attachments === (mac.turningOff ? 'off' : 'on')) {
      app.toast(mac.turningOff ? 'Photos and files from iMessage are off.' : 'Photos and files from iMessage now show in Ligatures.');
      if (!mac.turningOff) {
        mac.extra = null;
        people.clear(); // so that photos that didn’t load are tried again
        photos.clear();
      }
    }
    if (mac.extra && !mac.turningOff && typing && mac.extra in typing) {
      // It was just set up, so its steps are done. After turning one off there’s more to read, so those stay.
      const name = mac.extra === 'signal' ? 'Signal' : 'iMessage';
      app.toast(typing[mac.extra] ? `Typing indicators are on for ${name}.` : `Typing indicators are set up for ${name}, but aren’t working yet.`);
      mac.extra = null;
    }
    app.session().messages = mac.info.mac ? 'on' : 'none';
  } catch (e) {
    mac.error = e.message;
  }
  clearTimeout(mac.timer); // another check may have finished meanwhile
  if (macDraw() && document.getElementById('settings-dlg')?.open) mac.timer = setTimeout(macShown, mac.command || mac.extra ? 4000 : 20_000);
}

async function copyCommand(text) {
  const copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
  app.toast(copied ? 'Copied.' : 'Your browser didn’t allow copying. Click the command to select it, then copy it.');
}

async function macClick(what, t) {
  try {
    if (what === 'extra') {
      const s = t.dataset.extra;
      mac.extra = mac.extra === s ? null : s;
      mac.turningOff = s === 'attachments' ? mac.info?.mac?.attachments === 'on' : s in (mac.info?.mac?.typing ?? {});
      macDraw();
      const button = document.querySelector(`[data-extra="${s}"]`);
      button?.focus({ preventScroll: true });
      if (mac.extra) button?.closest('.set-row').scrollIntoView({ block: 'start', behavior: gently() });
      return macShown(); // and keep a closer eye on it while the steps are open
    }
    if (what === 'copy-extra') {
      return copyCommand(t.dataset.command);
    }
    if (what === 'connect') {
      mac.command = (await app.api('/mac', { method: 'POST' })).command;
      macDraw();
      document.getElementById('mac-settings')?.scrollIntoView({ block: 'start', behavior: gently() });
      return macShown();
    }
    if (what === 'copy') {
      return copyCommand(mac.command);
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

/** The conversation a message is in, as somewhere to send. */
const targetOf = (st, m) => st.targets.find((t) => t.existing && inChat({ id: t.id.slice('chat '.length), chats: t.chats })(m))?.id;
/** The very thread a message is in, which a reply has to go to. */
const threadOf = (st, m) => {
  const id = [...(only() ? threadsOf(only()) : []), ...st.targets.filter((t) => t.existing).flatMap((t) => t.chats ?? [t.id.slice('chat '.length)])].find((x) => m.id.startsWith(`${x} `));
  return id && `chat ${id}`;
};

async function act(d, st, t) {
  const what = t.dataset.chat;
  if (what === 'send') return send(d, st, t.closest('[data-chat-key]').dataset.chatKey);
  if (what === 'react') return react(d, st, t.dataset.id, t.dataset.emoji);
  if (what === 'file') return openFile(d, st, t.dataset.id, Number(t.dataset.n));
  if (what === 'record') return record(d, st, t.closest('[data-chat-key]').dataset.chatKey);
  if (what === 'record-stop' || what === 'record-cancel') return stopRecording(what === 'record-stop');
  if (what === 'menu') {
    st.menu = st.menu === t.dataset.id ? null : t.dataset.id;
    return redraw(d.id);
  }
  if (t.dataset.id) {
    const { m, key } = findMessage(st, t.dataset.id);
    if (!m) return;
    const f = draftFor(st, key);
    st.menu = null;
    if (what === 'copy') {
      await navigator.clipboard.writeText(m.text);
      app.toast('Copied.');
    } else if (what === 'unsend') {
      redraw(d.id);
      if (await app.confirm({ title: 'Unsend this message?', body: 'It’s removed for everyone, on phones that support it. They may already have seen it.', action: 'Unsend' })) await change(d, st, m, key, 'unsend');
    } else if (!f.busy) {
      if (f.edit) stopEditing(f);
      if (what === 'edit') Object.assign(f, { edit: m, kept: f.text, text: m.text });
      if (what === 'reply') {
        f.reply = m;
        if (key === 'one') st.target = targetOf(st, m) ?? st.target;
      }
      redraw(d.id);
      return box(key)?.focus();
    }
    return redraw(d.id);
  }
  const key = t.closest('[data-chat-key]')?.dataset.chatKey;
  if (!key) return;
  const f = draftFor(st, key);
  if (what === 'cancel-reply') f.reply = null;
  if (what === 'cancel-edit') stopEditing(f);
  if (what === 'remove-photo') {
    URL.revokeObjectURL(f.photo.url);
    f.photo = null;
  }
  redraw(d.id);
  box(key)?.focus();
}

export function initChats(deps) {
  app = deps;
  document.addEventListener('click', (e) => {
    const m = e.target.closest?.('[data-mac]');
    if (m) return macClick(m.dataset.mac, m);
    const t = e.target.closest?.('[data-chat]');
    const d = app.contact();
    if (!t || t.disabled || !d) return;
    const st = stateFor(d);
    if (t.dataset.chat === 'more') (only()?.id ? page : more)(d.id, st);
    else if (t.dataset.chat === 'group-more') olderInGroup(d.id, st);
    else if (t.dataset.chat === 'group') {
      st.group = st.group === t.dataset.id ? null : t.dataset.id;
      redraw(d.id);
      if (st.group) loadGroup(d.id, st);
    } else if (t.dataset.chat === 'retry') load(d.id, st).then(() => st.group && loadGroup(d.id, st));
    else act(d, st, t);
  });
  // In a conversation on its own, the latest stays in view as messages and photos arrive, until you scroll up.
  document.addEventListener('scroll', (e) => {
    const t = e.target;
    if (t.classList?.contains('thread-scroll') && t.closest('#chats')) atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
  }, true);
  document.addEventListener('load', (e) => e.target.closest?.('#chats > .thread-scroll') && toEnd(), true);
  addEventListener('resize', toEnd);
  const keyOf = (el) => el.closest('[data-chat-key]').dataset.chatKey;
  document.addEventListener('input', (e) => {
    const t = e.target;
    const d = app.contact();
    if (!t.dataset?.chatInput || !d) return;
    const st = stateFor(d);
    if (t.dataset.chatInput === 'target') {
      st.target = t.value;
      const f = draftFor(st, 'one');
      if (f.reply && t.value !== targetOf(st, f.reply)) f.reply = null; // it was in the other conversation
      redraw(d.id);
    } else {
      draftFor(st, keyOf(t)).text = t.value;
      wrote(d, st, keyOf(t), t.value);
    }
    if (t.tagName === 'TEXTAREA') app.autosize(t);
  });
  document.addEventListener('change', (e) => {
    const d = app.contact();
    if (e.target.dataset?.chatExpiry && d) return expire(d, stateFor(d), e.target.dataset.chatExpiry, Number(e.target.value));
    if (e.target.dataset?.chatFile == null || !d) return;
    const file = e.target.files[0];
    if (file) addPhoto(d, stateFor(d), keyOf(e.target), file);
  });
  document.addEventListener('paste', (e) => {
    const d = app.contact();
    const file = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
    if (e.target.dataset?.chatInput !== 'text' || !file || !d) return;
    e.preventDefault();
    addPhoto(d, stateFor(d), keyOf(e.target), file);
  });
  document.addEventListener('keydown', (e) => {
    const d = app.contact();
    if (!d || e.isComposing) return;
    const st = stateFor(d);
    if (e.key === 'Enter' && e.target.dataset?.chatEmoji) {
      e.preventDefault();
      if (e.target.value.trim()) react(d, st, e.target.dataset.chatEmoji, e.target.value.trim());
      return;
    }
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.target.dataset?.chatInput !== 'text') return;
    e.preventDefault();
    send(d, st, keyOf(e.target));
  });
  // New messages turn up while the card is open and you’re looking at it.
  setInterval(() => {
    const d = app.contact();
    const el = document.getElementById('chats');
    if (!d || document.hidden || !el || stale(el)) return;
    const st = stateFor(d);
    typingTick();
    if (!Object.values(st.drafts).some((f) => f.busy) && !st.more && Date.now() - st.at > (st.status === 'error' ? POLL_OFF : POLL)) load(d.id, st);
  }, 3000);
}
