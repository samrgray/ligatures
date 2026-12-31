// Settings › Accounts › Move to One Account…: when two Google accounts are connected, what
// Ligatures keeps about people in one goes to the same people in the other, along with any
// Google details they’re missing, and the first is disconnected. You see everything that will be
// added, and choose where both have something, before anything happens.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const CHUNK = 5; // each takes several requests to Google, and the server may only make so many at once
const PAUSE = 20_000; // when Google asks for one; it counts by the minute
const FATES = [
  ['create', 'Add to Google Contacts'],
  ['keep', 'Keep as a draft'],
  ['leave', 'Leave behind'],
];
const isFate = (v) => FATES.some(([id]) => id === v);

let app;
// { from, to, plan, choice: Map(id → a fate or a contact ID), picks: Map(id → { key: pick }),
//   skip: Set(ids to add nothing to), lists, busy, error }
let M = null;

export const initMove = (a) => (app = a);

/** The rows under your accounts: moving, when there’s more than one, and undoing what a move added. */
export function moveSettings(accounts, moved, restore) {
  const row = (label, note, action, button) =>
    `<div class="set-row"><div class="set-text"><div class="set-label">${label}</div><div class="set-note">${note}</div></div><button type="button" class="btn" data-action="${action}">${button}</button></div>`;
  const rows = [
    accounts.length > 1
      ? row('Move to one account', 'Takes your fields, reminders and Google details from one account’s people to the same people in another, then disconnects the first.', 'move-account', 'Move…')
      : '',
    moved
      ? row('What moving added to Google', `${count(moved.people, 'contact', 'contacts')} changed or created on ${esc(app.shortDate(moved.at))}. Can be undone for 30 days.`, 'move-undo', 'Undo…')
      : '',
    restore
      ? row('Go back to before the move', `Ligatures as it was on ${esc(app.shortDate(restore.at))}, with the old account connected. Kept until ${esc(app.shortDate(restore.until))}.`, 'move-restore', 'Restore…')
      : '',
  ].join('');
  return rows ? `<div class="set-group">${rows}</div>` : '';
}

export async function openMove(accounts) {
  let dlg = document.getElementById('move-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'move-dlg';
    dlg.className = 'move-dlg';
    dlg.setAttribute('aria-labelledby', 'move-title');
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => M?.busy && e.preventDefault());
    dlg.addEventListener('close', () => M?.touched && location.reload());
    dlg.addEventListener('change', changed);
    dlg.addEventListener('click', clicked);
  }
  // Accounts come oldest first: move from the oldest to the newest unless you swap them.
  M = { from: accounts[0].id, to: accounts[accounts.length - 1].id, plan: null, choice: new Map(), picks: new Map(), skip: new Set(), lists: true, busy: '', error: '' };
  draw();
  if (!dlg.open) dlg.showModal();
  await load();
}

/** Compare the two accounts as they are now. Choices already made stay, where they still apply. */
async function load() {
  const m = M;
  m.plan = null;
  m.error = '';
  draw();
  try {
    const { results } = await app.api('/sync', { method: 'POST' });
    const failed = results.find((r) => r.error);
    if (failed) throw new Error(failed.error);
    const plan = await app.api('/accounts/move', { method: 'POST', body: { action: 'preview', from: m.from, to: m.to } });
    const was = m.choice;
    m.choice = new Map(
      plan.people.map((p) => {
        const before = was.get(p.id);
        const still = isFate(before) || p.options.some((o) => o.id === before);
        return [p.id, still && !(before === 'create' && p.pick) ? before : (p.pick ?? 'keep')];
      }),
    );
    m.plan = plan;
  } catch (e) {
    m.error = e.message;
  }
  if (M === m) draw();
}

const optionOf = (p) => p.options.find((o) => o.id === M.choice.get(p.id));
const pickOf = (p, c) => M.picks.get(p.id)?.[c.key] ?? c.pick;
const picksFor = (p, o) => Object.fromEntries(o.choices.map((c) => [c.key, pickOf(p, c)]));

function choiceRow(p, c) {
  const pick = pickOf(p, c);
  const one = (id, title, value, photo) =>
    `<label class="move-opt"><input type="radio" name="mv-${esc(p.id)}-${c.key}" data-move-pick="${esc(p.id)}" data-key="${c.key}" value="${id}"${pick === id ? ' checked' : ''}><span><span class="move-from">${title}</span>${photo ? `<img src="${esc(photo)}" alt="${title} photo" referrerpolicy="no-referrer">` : esc(value)}</span></label>`;
  return `<fieldset class="move-choice"><legend>${esc(c.label)}: both have one</legend>
      ${one('real', 'New account', c.real, c.photos?.[0])}${one('other', 'Old account', c.other, c.photos?.[1])}${c.both ? one('both', 'Keep both', '') : ''}</fieldset>`;
}

function row(p) {
  const v = M.choice.get(p.id);
  const o = optionOf(p);
  const skip = M.skip.has(p.id);
  const notes = [
    o?.own ? 'Already has Ligatures fields there, which win.' : '',
    v === 'leave' && p.own ? 'What Ligatures keeps about them will be deleted.' : '',
    v === 'create' ? 'Created with everything the old contact has.' : '',
  ].filter(Boolean);
  return `<div class="move-row">
      <div class="move-who"><b>${esc(p.name)}</b>${p.detail ? `<span>${esc(p.detail)}</span>` : ''}</div>
      <select class="input" data-move="${esc(p.id)}" aria-label="What happens to ${esc(p.name)}">
        ${p.options.map((x) => `<option value="${esc(x.id)}"${x.id === v ? ' selected' : ''}>Same as ${esc(x.name)}${x.detail ? ` · ${esc(x.detail)}` : ''}</option>`).join('')}
        ${FATES.map(([id, label]) => `<option value="${id}"${id === v ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
      ${
        o?.adds.length || o?.choices.length
          ? `<div class="move-more"><label class="move-add"><input type="checkbox" data-move-add="${esc(p.id)}"${skip ? '' : ' checked'}><span>${o.adds.length ? 'Add to the Google contact' : 'Use the choices below'}</span></label>
              ${skip ? '' : `${o.adds.length ? `<ul>${o.adds.map((a) => `<li><span class="move-from">${esc(a.label)}</span>${a.photo ? `<img src="${esc(a.photo)}" alt="" referrerpolicy="no-referrer">` : `<span>${esc(a.value)}</span>`}</li>`).join('')}</ul>` : ''}${o.choices.map((c) => choiceRow(p, c)).join('')}`}</div>`
          : ''
      }
      ${notes.length ? `<div class="move-note">${esc(notes.join(' '))}</div>` : ''}
    </div>`;
}

const section = (id, title, people, open, all) =>
  people.length
    ? `<details class="move-set" data-set="${id}"${open ? ' open' : ''}><summary>${title} <span>${people.length.toLocaleString()}</span></summary>
        ${all && people.length > 1 ? `<label class="move-all"><span>Set all to</span><select class="input" data-move-all="${id}"><option value="">Choose…</option>${FATES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>` : ''}
        ${people.map(row).join('')}</details>`
    : '';

/** Decided once per preview, so people don’t jump between sections as you choose. */
function sections() {
  const all = M.plan.people;
  const clash = (p) => p.pick && p.options.find((o) => o.id === p.pick).choices.some((c) => c.key !== 'photo');
  const gains = (p) => p.pick && !clash(p) && p.options.find((o) => o.id === p.pick).adds.length;
  return {
    clash: all.filter(clash),
    unsure: all.filter((p) => !p.pick && p.options.length),
    none: all.filter((p) => !p.pick && !p.options.length),
    gains: all.filter(gains),
    same: all.filter((p) => p.pick && !clash(p) && !gains(p)),
  };
}

function totals() {
  let changes = 0;
  let creates = 0;
  for (const p of M.plan.people) {
    const o = optionOf(p);
    if (M.choice.get(p.id) === 'create') creates++;
    else if (o && !M.skip.has(p.id) && (o.adds.length || o.choices.some((c) => pickOf(p, c) !== 'real'))) changes++;
  }
  return `${count(changes, 'Google contact gets', 'Google contacts get')} new details, and ${creates.toLocaleString()} ${creates === 1 ? 'is' : 'are'} created.`;
}

function body() {
  const { plan } = M;
  if (!plan) return M.error ? '' : '<p>Syncing and comparing the two accounts…</p>';
  const side = (label, a) => `<div class="move-side"><span>${label}</span><b>${count(a.people, 'contact', 'contacts')}</b><span>Connected ${esc(app.shortDate(a.connectedAt))}</span></div>`;
  const along = [plan.drafts ? count(plan.drafts, 'draft', 'drafts') : '', plan.archived ? count(plan.archived, 'archived contact', 'archived contacts') : ''].filter(Boolean).join(' and ');
  const missing = plan.lists.filter((l) => !l.there).map((l) => l.name);
  const s = sections();
  return `<div class="move-sides">${side('Move from', plan.from)}<button type="button" class="btn" data-move-swap>Swap</button>${side('Keep', plan.to)}</div>
    <p>Fields, reminders, relationships, recordings and history move with each person. Google details the new contact doesn’t have are added to it, as listed below. A draft stays only in Ligatures until you add it to Google.${along ? ` Your ${along} come along too.` : ''}</p>
    ${section('clash', 'Both have something different', s.clash, true)}${section('unsure', 'Might be the same person', s.unsure, true, true)}${section('none', 'No match', s.none, true, true)}${section('gains', 'Matched, with details to add', s.gains, s.gains.length <= 20)}${section('same', 'Matched, nothing to add', s.same, false)}
    ${plan.lists.length ? `<label class="move-lists"><input type="checkbox" data-move-lists${M.lists ? ' checked' : ''}><span>Put people on the same lists in the new account${missing.length ? `, and create ${esc(missing.join(', '))}` : ''}</span></label>` : ''}`;
}

function draw() {
  const dlg = document.getElementById('move-dlg');
  if (!dlg || !M) return;
  const open = new Map([...dlg.querySelectorAll('details')].map((d) => [d.dataset.set, d.open]));
  const top = dlg.querySelector('.move-body')?.scrollTop ?? 0;
  if (M.done) {
    const d = M.done;
    dlg.innerHTML = `<form method="dialog" class="dlg"><h2 id="move-title">Moved</h2>
        <p>${count(d.moved, 'person', 'people')} moved, ${count(d.drafts, 'draft', 'drafts')} kept, ${d.left.toLocaleString()} left behind. The old account is no longer connected.</p>
        <p>For 30 days, Settings › Accounts can put Ligatures back as it was, and take back what this added to Google Contacts. During that time, Ligatures keeps its access to the old account, so it can be connected again.</p>
        ${d.skipped.length ? `<p>Google didn’t take new people on ${esc(d.skipped.join(', '))}.</p>` : ''}
        <div class="dlg-foot"><button type="button" class="btn primary" data-move-done autofocus>Done</button></div></form>`;
    return;
  }
  dlg.innerHTML = `<div class="dlg"><h2 id="move-title">Move to one account</h2>
      <div class="move-body">${body()}</div>
      ${M.plan ? `<p><b data-move-totals>${esc(totals())}</b> For 30 days you can undo that, and put Ligatures back exactly as it is now, in Settings › Accounts. The old Google account’s contacts aren’t touched. You can also <a class="link" href="/api/backup" download>download a backup</a> to keep.</p>` : ''}
      ${M.error ? `<p class="log-error" role="alert">${esc(M.error)}</p>` : ''}
      <div class="dlg-foot"><button type="button" class="btn" data-move-cancel>Cancel</button>
        ${M.plan || M.busy ? '' : M.error ? '<button type="button" class="btn" data-move-again>Try Again</button>' : ''}
        <button type="button" class="btn destructive" data-move-go${M.plan && !M.busy ? '' : ' disabled'}>${esc(M.busy || 'Move and Disconnect')}</button></div></div>`;
  for (const d of dlg.querySelectorAll('details')) if (open.has(d.dataset.set)) d.open = open.get(d.dataset.set);
  dlg.querySelector('.move-body').scrollTop = top;
  if (M.busy) for (const el of dlg.querySelectorAll('button, select, input')) el.disabled = true;
}

function changed(e) {
  const t = e.target;
  if (t.matches('[data-move-lists]')) return void (M.lists = t.checked);
  if (t.dataset.moveAll) {
    if (!t.value) return;
    for (const p of sections()[t.dataset.moveAll]) M.choice.set(p.id, t.value);
    return draw();
  }
  const id = t.dataset.move ?? t.dataset.moveAdd ?? t.dataset.movePick;
  if (!id) return;
  if (t.dataset.move) M.choice.set(id, t.value);
  else if (t.dataset.moveAdd) M.skip[t.checked ? 'delete' : 'add'](id);
  else M.picks.set(id, { ...M.picks.get(id), [t.dataset.key]: t.value });
  const totalsEl = document.querySelector('#move-dlg [data-move-totals]');
  totalsEl.textContent = totals();
  if (t.dataset.movePick) return; // the radio shows it already
  const kind = t.dataset.move ? 'move' : 'move-add';
  t.closest('.move-row').outerHTML = row(M.plan.people.find((x) => x.id === id));
  document.querySelector(`#move-dlg [data-${kind}="${CSS.escape(id)}"]`)?.focus();
}

function clicked(e) {
  const dlg = document.getElementById('move-dlg');
  if (e.target.closest('[data-move-done]')) return location.replace('/');
  if (e.target.closest('[data-move-cancel]')) return dlg.close();
  if (e.target.closest('[data-move-again]')) return load();
  if (e.target.closest('[data-move-swap]')) {
    [M.from, M.to] = [M.to, M.from];
    M.choice = new Map();
    M.picks = new Map();
    M.skip = new Set();
    return load();
  }
  if (e.target.closest('[data-move-go]')) return go();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function go() {
  const m = M;
  const by = { create: [], keep: [], leave: [] };
  const pairs = [];
  const items = [];
  for (const p of m.plan.people) {
    const v = m.choice.get(p.id);
    if (by[v]) {
      by[v].push(p.id);
      continue;
    }
    const o = optionOf(p);
    pairs.push({ id: p.id, into: v });
    if (!m.skip.has(p.id) && (o.adds.length || o.choices.some((c) => pickOf(p, c) !== 'real'))) items.push({ id: p.id, into: v, etag: p.etag, intoEtag: o.etag, picks: picksFor(p, o) });
  }
  const seen = new Map();
  for (const x of pairs) {
    if (seen.has(x.into)) {
      const name = (id) => m.plan.people.find((p) => p.id === id).name;
      m.error = `${name(seen.get(x.into))} and ${name(x.id)} are matched to the same contact. Change one of them.`;
      return draw();
    }
    seen.set(x.into, x.id);
  }
  const post = (action, more) => app.api('/accounts/move', { method: 'POST', body: { action, from: m.from, to: m.to, ...more } });
  const step = (text) => {
    m.busy = text;
    draw();
  };
  m.error = '';
  try {
    m.touched = true;
    let left = items;
    while (left.length) {
      step(`Adding details, ${(items.length - left.length).toLocaleString()} of ${items.length.toLocaleString()}…`);
      const r = await post('details', { items: left.slice(0, CHUNK) });
      const done = new Set(r.done);
      left = left.filter((x) => !done.has(x.id)).map((x) => (r.etags[x.into] ? { ...x, intoEtag: r.etags[x.into] } : x));
      if (r.wait) await pause(step);
    }
    let make = by.create;
    while (make.length) {
      step(`Creating contacts, ${(by.create.length - make.length).toLocaleString()} of ${by.create.length.toLocaleString()}…`);
      const r = await post('create', { ids: make.slice(0, CHUNK) });
      pairs.push(...r.pairs);
      const done = new Set(r.pairs.map((x) => x.id));
      make = make.filter((id) => !done.has(id));
      if (r.wait) await pause(step);
    }
    let skipped = [];
    if (m.lists && m.plan.lists.length) {
      step('Copying lists…');
      ({ skipped } = await patiently(() => post('lists', { pairs }), step));
    }
    for (let i = 0; i < by.keep.length; i += CHUNK) {
      step(`Copying drafts, ${i.toLocaleString()} of ${by.keep.length.toLocaleString()}…`);
      await patiently(() => post('copy', { ids: by.keep.slice(i, i + CHUNK) }), step);
    }
    step('Moving…');
    m.done = { ...(await post('finish', { pairs, keep: by.keep, leave: by.leave })), skipped };
    m.touched = false;
  } catch (e) {
    // Some of it may be done. Look again: what’s already there isn’t offered twice.
    m.busy = '';
    await load();
    m.error = e.message;
  }
  m.busy = '';
  draw();
}

async function pause(step) {
  step('Waiting for Google…');
  await sleep(PAUSE);
}

async function patiently(fn, step) {
  for (let tries = 0; ; tries++) {
    try {
      return await fn();
    } catch (e) {
      if (e.code !== 'google_busy' || tries >= 5) throw e;
      await pause(step);
    }
  }
}

/** Take back everything moving added in Google. Returns who was left alone, having changed since. */
async function takeBack(say) {
  const kept = new Set();
  for (;;) {
    const r = await app.api('/accounts/move', { method: 'POST', body: { action: 'undo' } });
    r.kept.forEach((n) => kept.add(n));
    if (!r.left) return [...kept];
    say(r.wait ? 'Waiting for Google…' : `${r.left.toLocaleString()} left…`);
    if (r.wait) await sleep(PAUSE);
  }
}
const exceptions = (names) => (names.length ? `where something changed since: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}` : '');

/** Settings › Accounts › Undo…: take back what moving added in Google. */
export async function undoMoved(button) {
  const ok = await app.confirm({
    title: 'Undo what moving added to Google?',
    body: 'Details, photos and lists it added are taken off again, and contacts it created become drafts in Ligatures. Anything you’ve changed since stays as it is. Your Ligatures data stays where it is.',
    action: 'Undo',
  });
  if (!ok) return;
  const label = button.textContent;
  button.disabled = true;
  try {
    const except = exceptions(await takeBack((text) => (button.textContent = text)));
    await app.api('/sync', { method: 'POST' }).catch(() => {}); // undone either way; the next sync catches up
    app.toast(except ? `Undone, except ${except}.` : 'Undone.', except ? 9000 : 4000);
    await app.done();
  } catch (e) {
    button.disabled = false;
    button.textContent = label;
    app.handleError(e);
  }
}

/** Settings › Accounts › Restore…: everything in Ligatures as it was just before the move. */
export async function openRestore(moved) {
  document.getElementById('restore-dlg')?.remove();
  const dlg = document.createElement('dialog');
  dlg.id = 'restore-dlg';
  dlg.className = 'move-dlg';
  dlg.setAttribute('aria-labelledby', 'restore-title');
  document.body.append(dlg);
  const state = { plan: null, back: Boolean(moved), busy: '', error: '', done: null };
  const redraw = () => {
    if (state.done) {
      dlg.innerHTML = `<div class="dlg"><h2 id="restore-title">Restored</h2><p>Ligatures is back as it was before the move, with both accounts connected.</p>
        ${state.done.except ? `<p>In Google, these additions were left ${esc(state.done.except)}.</p>` : ''}
        ${state.done.sync ? `<p>Syncing with Google didn’t work yet: ${esc(state.done.sync)} If it keeps happening, use Add Google Account to sign in to that account again.</p>` : ''}
        <div class="dlg-foot"><button type="button" class="btn primary" data-close autofocus>Done</button></div></div>`;
      return;
    }
    const p = state.plan;
    const newer = p?.kinds.filter((k) => k.newer) ?? [];
    dlg.innerHTML = `<div class="dlg"><h2 id="restore-title">Go back to before the move?</h2>
      ${
        p
          ? `<div class="move-body"><p>This replaces everything in Ligatures with the copy from ${esc(new Date(p.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}, and connects the old account again. The new account stays connected too.</p>
        <table class="restore-table"><thead><tr><th scope="col">What’s in Ligatures</th><th scope="col">Now</th><th scope="col">After restoring</th></tr></thead>
          <tbody>${p.kinds.map((k) => `<tr><th scope="row">${esc(k.name)}</th><td>${k.now.toLocaleString()}</td><td>${k.saved.toLocaleString()}</td></tr>`).join('')}</tbody></table>
        <p>${newer.length ? `<b>Added or changed since the move, and lost if you restore:</b> ${esc(newer.map((k) => `${k.name.toLowerCase()} (${k.newer.toLocaleString()})`).join(', '))}.` : 'Nothing has been added in Ligatures since the move.'} Changes to your fields, lists’ order, and settings since then go too. <a class="link" href="/api/backup" download>Download a backup</a> to keep a record of how it is now.</p>
        <p>Edits you’ve made in Google Contacts since the move stay.</p>
        ${moved ? `<label class="move-lists"><input type="checkbox" data-back${state.back ? ' checked' : ''}><span>Also take back what the move added to Google (${count(moved.people, 'contact', 'contacts')}). Contacts it created are deleted from Google, with any changes made to them since.</span></label>` : ''}</div>`
          : state.error ? '' : '<p>Checking the saved copy…</p>'
      }
      ${state.error ? `<p class="log-error" role="alert">${esc(state.error)}</p>` : ''}
      <div class="dlg-foot">${p ? '<button type="button" class="btn" data-forget>Delete the Copy…</button><span class="grow"></span>' : ''}<button type="button" class="btn" data-close>Cancel</button>
        <button type="button" class="btn destructive" data-restore${p && !state.busy ? '' : ' disabled'}>${esc(state.busy || 'Restore')}</button></div></div>`;
    if (state.busy) for (const el of dlg.querySelectorAll('button, input')) el.disabled = true;
  };
  const say = (text) => {
    state.busy = text;
    redraw();
  };
  const post = (body) => app.api('/accounts/restore', { method: 'POST', body });
  dlg.addEventListener('cancel', (e) => state.busy && e.preventDefault());
  dlg.addEventListener('close', () => (state.done ? location.replace('/') : dlg.remove()));
  dlg.addEventListener('change', (e) => e.target.matches('[data-back]') && (state.back = e.target.checked));
  dlg.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) return dlg.close();
    if (e.target.closest('[data-forget]')) {
      const ok = await app.confirm({ title: 'Delete the saved copy?', body: 'You won’t be able to go back to before the move. Ligatures gives up its access to the old Google account.', action: 'Delete' });
      if (!ok) return;
      try {
        const { stillConnected } = await post({ action: 'delete' });
        dlg.close();
        app.toast(stillConnected.length ? 'Deleted. Google didn’t confirm that access ended, so check the old Google account’s settings.' : 'Deleted.', stillConnected.length ? 9000 : 4000);
        await app.done();
      } catch (err) {
        app.handleError(err);
      }
      return;
    }
    if (!e.target.closest('[data-restore]')) return;
    state.error = '';
    try {
      let except = '';
      if (moved && state.back) {
        say('Taking back additions…');
        except = exceptions(await takeBack(say));
      }
      say('Restoring…');
      await post({ action: 'restore', id: state.plan.id });
      say('Syncing…');
      const sync = await app.api('/sync', { method: 'POST' }).then(({ results }) => results.find((r) => r.error)?.error ?? '', (err) => err.message);
      state.done = { except, sync };
    } catch (err) {
      state.error = err.message;
    }
    state.busy = '';
    redraw();
  });
  redraw();
  dlg.showModal();
  try {
    state.plan = await post({ action: 'preview' });
  } catch (err) {
    state.error = err.message;
  }
  redraw();
}
