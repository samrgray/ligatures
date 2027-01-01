// “New message” on the Messages page. One person opens what you’ve said so far, ready to write; several start a
// Signal or iMessage/text group through your Mac.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let app = null; // { api, toast, contacts, contact(id), face(contact), chats(), openOne(id), started() }
let N = null; // { people: [{ id, phones, phone }], query, service, title, text, busy, request }

const dlg = () => document.getElementById('newchat-dlg');
const $ = (sel) => dlg().querySelector(sel);

export function openNewChat() {
  N = { people: [], query: '', service: 'imessage', title: '', text: '', busy: false, request: null };
  render();
  dlg().showModal();
  $('#nc-q').focus();
}

function chips() {
  return N.people
    .map((p) => {
      const c = app.contact(p.id);
      const name = c?.displayName || 'No name';
      return `<span class="rem-chip"><span class="mini-av" aria-hidden="true">${c ? app.face(c) : ''}</span>${esc(name)}${
        p.phones?.length > 1 && group()
          ? `<select class="nc-phone" data-nc-phone="${esc(p.id)}" aria-label="Number for ${esc(name)}">${p.phones.map((x) => `<option value="${esc(x.value)}"${x.value === p.phone ? ' selected' : ''}>${esc([x.label, x.value].filter(Boolean).join(' '))}</option>`).join('')}</select>`
          : ''
      }<button type="button" data-nc-drop="${esc(p.id)}" aria-label="Remove ${esc(name)}">×</button></span>`;
    })
    .join('');
}

function matches() {
  const words = N.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const found = app.contacts().filter((c) => !N.people.some((p) => p.id === c.id) && words.every((w) => c.search.includes(w))).slice(0, 8);
  if (!found.length) return '<div class="menu-empty">No matches.</div>';
  return found
    .map((c) => `<button type="button" role="option" data-nc-pick="${esc(c.id)}"><span class="mini-av" aria-hidden="true">${app.face(c)}</span><span class="cell-name">${esc(c.displayName || 'No name')}</span>${c.organization ? `<span class="muted">${esc(c.organization)}</span>` : ''}</button>`)
    .join('');
}

const group = () => N.people.length > 1;
const ready = () => !N.busy && (group() ? app.chats() && N.text.trim() : N.people.length === 1);

function render() {
  const on = (k) => `aria-pressed="${N.service === k}"`;
  dlg().innerHTML = `<form class="dlg rem-form">
      <h2 id="nc-title">New Message</h2>
      <div class="f">To
        <div class="rem-people" id="nc-people">${chips()}</div>
        <input class="input" id="nc-q" type="search" placeholder="Search contacts" autocomplete="off" spellcheck="false" aria-label="Add a person" value="${esc(N.query)}">
        <div class="rel-results" id="nc-results" role="listbox" aria-label="Matches">${matches()}</div>
      </div>
      ${
        !group()
          ? '<p class="mail-note">Choose one person to write to, or several to start a group.</p>'
          : !app.chats()
            ? '<p class="mail-note">Groups go through your Mac. Connect one in Settings, under Accounts.</p>'
            : `<div class="seg nc-service" role="group" aria-label="Send with"><button type="button" data-nc-service="imessage" ${on('imessage')}>iMessage or text</button><button type="button" data-nc-service="signal" ${on('signal')}>Signal</button></div>
              ${N.service === 'signal' ? `<input class="input" id="nc-name" placeholder="Group name (optional)" aria-label="Group name" maxlength="100" value="${esc(N.title)}">` : ''}
              <textarea class="input" id="nc-text" rows="3" placeholder="Message" aria-label="Message">${esc(N.text)}</textarea>`
      }
      <div class="dlg-foot">
        <button type="button" class="btn" data-nc="cancel">Cancel</button>
        <button type="submit" class="btn primary"${ready() ? '' : ' disabled'}>${N.busy ? 'Sending…' : group() ? 'Send' : 'Continue'}</button>
      </div>
    </form>`;
}

/** Redraws, leaving the cursor where it was. */
function redraw(focus = document.activeElement?.id) {
  render();
  const el = focus && document.getElementById(focus);
  if (el && dlg().contains(el)) {
    el.focus();
    if (el.value) el.setSelectionRange?.(el.value.length, el.value.length);
  }
}

async function pick(id) {
  const p = { id };
  N.people.push(p);
  N.query = '';
  N.request = null;
  redraw('nc-q');
  const mine = N;
  try {
    const { card } = await app.api(`/contacts/${id}`);
    p.phones = card.phones;
    p.phone = (card.phones.find((x) => /mobile|cell|iphone/i.test(x.label)) ?? card.phones[0])?.value;
  } catch {
    return; // the server picks their mobile or first number
  }
  if (N === mine && p.phones.length > 1) $('#nc-people').innerHTML = chips();
}

async function submit() {
  if (!ready()) return;
  if (!group()) {
    const { id } = N.people[0];
    dlg().close();
    return app.openOne(id);
  }
  const mine = N;
  N.busy = true;
  N.request ??= crypto.randomUUID();
  redraw();
  try {
    await app.api('/chats/start', { method: 'POST', body: { requestId: N.request, service: N.service, title: N.service === 'signal' ? N.title : '', text: N.text, people: N.people.map((p) => ({ contactId: p.id, phone: p.phone })) } });
    if (N === mine) dlg().close();
    app.toast('Sent.');
    app.started();
  } catch (e) {
    mine.busy = false;
    app.toast(e.message);
    // The group is there, or may be. Trying again would start another.
    if (e.code === 'started' || e.code === 'unsure') {
      if (N === mine) dlg().close();
      return app.started();
    }
    if (e.code) mine.request = null; // the server answered, so another try is a new one
    if (N === mine) redraw();
  }
}

export function initNewChat(deps) {
  app = deps;
  // The page around the dialog is redrawn at sign-in, so listen higher up.
  const here = (e) => N && dlg()?.contains(e.target);
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-inbox="new"]')) return openNewChat();
    if (!here(e) || N.busy) return;
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.nc === 'cancel') dlg().close();
    else if (t.dataset.ncPick) pick(t.dataset.ncPick);
    else if (t.dataset.ncDrop) {
      N.people = N.people.filter((p) => p.id !== t.dataset.ncDrop);
      N.request = null;
      redraw('nc-q');
    } else if (t.dataset.ncService) {
      Object.assign(N, { service: t.dataset.ncService, request: null });
      redraw('nc-text');
    }
  });
  document.addEventListener('input', (e) => {
    if (!here(e)) return;
    const t = e.target;
    if (t.id === 'nc-q') {
      N.query = t.value;
      $('#nc-results').innerHTML = matches();
      return;
    }
    if (t.dataset.ncPhone) N.people.find((p) => p.id === t.dataset.ncPhone).phone = t.value;
    if (t.id === 'nc-text') N.text = t.value;
    if (t.id === 'nc-name') N.title = t.value;
    N.request = null;
    $('button[type=submit]').disabled = !ready();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !here(e) || e.target.id !== 'nc-q') return;
    e.preventDefault();
    $('#nc-results [data-nc-pick]')?.click();
  });
  document.addEventListener('submit', (e) => {
    if (!here(e)) return;
    e.preventDefault();
    submit();
  });
}
