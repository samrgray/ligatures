// Settings › Accounts › Move to One Account…: when two Google accounts are connected, what
// Ligatures keeps about people in one goes to the same people in the other, and the first is
// disconnected. You check who matches whom before anything happens.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const CHUNK = 10;

let app;
let M = null; // { from, to, plan, choice: Map(id → 'keep' | 'leave' | contact ID), lists, busy, error }

export const initMove = (a) => (app = a);

/** The row under your accounts, when there’s more than one. */
export const moveSettings = (accounts) =>
  accounts.length > 1
    ? `<div class="set-group"><div class="set-row"><div class="set-text"><div class="set-label">Move to one account</div><div class="set-note">Takes your fields, reminders and the rest from one account’s people to the same people in another, then disconnects the first.</div></div><button type="button" class="btn" data-action="move-account">Move…</button></div></div>`
    : '';

export async function openMove(accounts) {
  let dlg = document.getElementById('move-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'move-dlg';
    dlg.className = 'move-dlg';
    dlg.setAttribute('aria-labelledby', 'move-title');
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => M?.busy && e.preventDefault());
    dlg.addEventListener('change', changed);
    dlg.addEventListener('click', clicked);
  }
  // Accounts come oldest first: move from the oldest to the newest unless you swap them.
  M = { from: accounts[0].id, to: accounts[accounts.length - 1].id, plan: null, choice: new Map(), lists: true, busy: '', error: '' };
  draw();
  if (!dlg.open) dlg.showModal();
  await load();
}

async function load() {
  const m = M;
  m.plan = null;
  m.error = '';
  draw();
  try {
    m.plan = await app.api('/accounts/move', { method: 'POST', body: { action: 'preview', from: m.from, to: m.to } });
    m.choice = new Map(m.plan.people.map((p) => [p.id, p.pick ?? (p.own ? 'keep' : 'leave')]));
  } catch (e) {
    m.error = e.message;
  }
  if (M === m) draw();
}

function row(p) {
  const v = M.choice.get(p.id);
  const chosen = p.options.find((o) => o.id === v);
  const notes = [
    chosen?.only.length ? `Only on the old contact: ${chosen.only.join(', ')}` : '',
    chosen?.own ? 'Already has fields of its own there, which win' : '',
    v === 'leave' && p.own ? 'What Ligatures keeps about them will be deleted' : '',
  ].filter(Boolean);
  return `<div class="move-row">
      <div class="move-who"><b>${esc(p.name)}</b>${p.detail ? `<span>${esc(p.detail)}</span>` : ''}</div>
      <select class="input" data-move="${esc(p.id)}" aria-label="What happens to ${esc(p.name)}">
        ${p.options.map((o) => `<option value="${esc(o.id)}"${o.id === v ? ' selected' : ''}>${esc(o.name)}${o.detail ? ` · ${esc(o.detail)}` : ''}</option>`).join('')}
        <option value="keep"${v === 'keep' ? ' selected' : ''}>Keep as a draft</option>
        <option value="leave"${v === 'leave' ? ' selected' : ''}>Leave behind</option>
      </select>
      ${notes.length ? `<div class="move-note">${esc(notes.join('. '))}.</div>` : ''}
    </div>`;
}

const section = (title, people, open) =>
  people.length ? `<details class="move-set"${open ? ' open' : ''}><summary>${title} <span>${people.length.toLocaleString()}</span></summary>${people.map(row).join('')}</details>` : '';

function body() {
  const { plan } = M;
  if (!plan) return M.error ? '' : '<p>Comparing the two accounts…</p>';
  const side = (label, a) => `<div class="move-side"><span>${label}</span><b>${count(a.people, 'contact', 'contacts')}</b><span>Connected ${esc(app.shortDate(a.connectedAt))}</span></div>`;
  const look = plan.people.filter((p) => !p.pick && (p.own || p.options.length));
  const matched = plan.people.filter((p) => p.pick);
  const rest = plan.people.filter((p) => !p.pick && !p.own && !p.options.length);
  const along = [plan.drafts ? count(plan.drafts, 'draft', 'drafts') : '', plan.archived ? count(plan.archived, 'archived contact', 'archived contacts') : ''].filter(Boolean).join(' and ');
  const missing = plan.lists.filter((l) => !l.there).map((l) => l.name);
  return `<div class="move-sides">${side('Move from', plan.from)}<button type="button" class="btn" data-move-swap>Swap</button>${side('Keep', plan.to)}</div>
    <p>Matched people’s fields, reminders, relationships, recordings and history move to the contact shown. A draft stays only in Ligatures until you add it to Google. People left behind stay only in the old Google account.${along ? ` Your ${along} come along too.` : ''}</p>
    ${section('Check these', look, true)}${section('Matched', matched, false)}${section('Only in the old account', rest, false)}
    ${plan.lists.length ? `<label class="move-lists"><input type="checkbox" data-move-lists${M.lists ? ' checked' : ''}><span>Put matched people on the same lists in the new account${missing.length ? `, and create ${esc(missing.join(', '))}` : ''}. This changes your Google Contacts.</span></label>` : ''}`;
}

function draw() {
  const dlg = document.getElementById('move-dlg');
  if (!dlg || !M) return;
  const open = [...dlg.querySelectorAll('details')].map((d) => [d.querySelector('summary').firstChild.textContent, d.open]);
  const top = dlg.querySelector('.move-body')?.scrollTop ?? 0;
  if (M.done) {
    const d = M.done;
    dlg.innerHTML = `<form method="dialog" class="dlg"><h2 id="move-title">Moved</h2>
        <p>${count(d.moved, 'person', 'people')} matched, ${count(d.drafts, 'draft', 'drafts')} kept, ${d.left.toLocaleString()} left behind. The old account is disconnected.</p>
        ${d.skipped.length ? `<p>Google didn’t take new people on ${esc(d.skipped.join(', '))}.</p>` : ''}
        ${d.stillConnected.length ? '<p>Google didn’t confirm that Ligatures lost its access to the old account. You can remove it in that Google account’s settings.</p>' : ''}
        <div class="dlg-foot"><button type="button" class="btn primary" data-move-done autofocus>Done</button></div></form>`;
    return;
  }
  dlg.innerHTML = `<div class="dlg"><h2 id="move-title">Move to one account</h2>
      <div class="move-body">${body()}</div>
      ${M.plan ? '<p>Contact details in Google aren’t copied, and contacts in the old Google account aren’t touched. Gmail has to be connected again afterwards. This can’t be undone, so <a class="link" href="/api/backup" download>download a backup</a> first.</p>' : ''}
      ${M.error ? `<p class="log-error" role="alert">${esc(M.error)}</p>` : ''}
      <div class="dlg-foot"><button type="button" class="btn" data-move-cancel>Cancel</button>
        <button type="button" class="btn destructive" data-move-go${M.plan && !M.busy ? '' : ' disabled'}>${esc(M.busy || 'Move and Disconnect')}</button></div></div>`;
  for (const d of dlg.querySelectorAll('details')) {
    const was = open.find(([t]) => t === d.querySelector('summary').firstChild.textContent);
    if (was) d.open = was[1];
  }
  dlg.querySelector('.move-body').scrollTop = top;
  if (M.busy) for (const el of dlg.querySelectorAll('button, select, input')) el.disabled = true;
}

function changed(e) {
  if (e.target.matches('[data-move-lists]')) M.lists = e.target.checked;
  const id = e.target.dataset.move;
  if (!id) return;
  M.choice.set(id, e.target.value);
  const p = M.plan.people.find((x) => x.id === id);
  e.target.closest('.move-row').outerHTML = row(p);
  document.querySelector(`#move-dlg [data-move="${CSS.escape(id)}"]`)?.focus();
}

function clicked(e) {
  const dlg = document.getElementById('move-dlg');
  if (e.target.closest('[data-move-done]')) return location.replace('/');
  if (e.target.closest('[data-move-cancel]')) return dlg.close();
  if (e.target.closest('[data-move-swap]')) {
    [M.from, M.to] = [M.to, M.from];
    return load();
  }
  if (e.target.closest('[data-move-go]')) return go();
}

async function go() {
  const m = M;
  const pairs = [];
  const keep = [];
  const leave = [];
  for (const [id, v] of m.choice) (v === 'keep' ? keep : v === 'leave' ? leave : pairs).push(v === 'keep' || v === 'leave' ? id : { id, into: v });
  const twice = pairs.find((x, i) => pairs.findIndex((y) => y.into === x.into) !== i);
  const name = (id) => m.plan.people.find((p) => p.id === id).name;
  if (twice) {
    m.error = `${name(pairs.find((x) => x.into === twice.into).id)} and ${name(twice.id)} are matched to the same contact. Change one of them.`;
    return draw();
  }
  const post = (action, more) => app.api('/accounts/move', { method: 'POST', body: { action, from: m.from, to: m.to, ...more } });
  const step = (text) => {
    m.busy = text;
    draw();
  };
  m.error = '';
  try {
    let skipped = [];
    if (m.lists && m.plan.lists.length) {
      step('Copying lists…');
      ({ skipped } = await post('lists', { pairs }));
    }
    for (let i = 0; i < keep.length; i += CHUNK) {
      step(`Copying ${Math.min(i + CHUNK, keep.length)} of ${keep.length}…`);
      await post('copy', { ids: keep.slice(i, i + CHUNK) });
    }
    step('Moving…');
    m.done = { ...(await post('finish', { pairs, keep, leave })), skipped };
  } catch (e) {
    m.error = e.message;
    if (e.code === 'conflict') {
      m.busy = '';
      await load();
      m.error = e.message;
    }
  }
  m.busy = '';
  draw();
}
