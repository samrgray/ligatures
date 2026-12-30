// Log Updates: say or type what happened (“Saw Ava and Ben at Priya’s party on Saturday; Ben’s at
// Fieldwork now”), check what Ligatures made of it, person by person, then make the changes.
// The server has an AI read the note (POST /updates/parse); each person’s changes are then made
// on their own (POST /updates/apply), so one failure doesn’t hold up the rest.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const showDay = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

let L = null; // the open dialog’s state

// ---------------------------------------------------------------- listening

const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;

/** Adds what you say to the end of the note as you say it. The browser does the listening. */
function listen() {
  if (!Recognition || L.rec) return;
  const mine = L;
  const rec = new Recognition();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = navigator.language || 'en-US';
  let base = mine.text.trimEnd();
  let settled = '';
  const put = (interim) => {
    mine.text = [base, (settled + interim).trim()].filter(Boolean).join(' ');
    const box = dlg().querySelector('[data-log-text]');
    if (box) {
      box.value = mine.text;
      box.scrollTop = box.scrollHeight;
    }
    syncReview();
  };
  rec.onresult = (e) => {
    settled = '';
    let interim = '';
    for (const r of e.results) {
      if (r.isFinal) settled += `${r[0].transcript} `;
      else interim += r[0].transcript;
    }
    put(interim);
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    mine.wants = false;
    mine.error =
      e.error === 'not-allowed' || e.error === 'service-not-allowed'
        ? 'Ligatures isn’t allowed to use the microphone. Allow it in the browser’s site settings, or type instead.'
        : 'Couldn’t listen just now. Type it instead, or try again.';
  };
  // Browsers stop listening after a pause; carry on until you say you’re done.
  rec.onend = () => {
    if (L !== mine || mine.rec !== rec) return;
    if (mine.wants) {
      base = mine.text.trimEnd();
      settled = '';
      try {
        return rec.start();
      } catch {
        /* fall through and stop */
      }
    }
    mine.rec = null;
    mine.wants = false;
    if (mine.step === 'say') render();
  };
  mine.error = '';
  mine.wants = true;
  mine.rec = rec;
  try {
    rec.start();
  } catch {
    mine.rec = null;
    mine.wants = false;
    mine.error = 'Couldn’t listen just now. Type it instead, or try again.';
  }
  render();
}

/** Stop, letting the last words come in. */
function stopListening() {
  if (!L?.rec) return Promise.resolve();
  const { rec } = L;
  L.wants = false;
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 1500);
    rec.addEventListener('end', () => (clearTimeout(t), resolve()), { once: true });
    rec.stop();
  });
}

// ---------------------------------------------------------------- the dialog

function dlg() {
  let d = document.getElementById('log-dlg');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'log-dlg';
    d.className = 'log-dlg';
    d.setAttribute('aria-labelledby', 'log-title');
    document.body.append(d);
    d.addEventListener('click', onClick);
    d.addEventListener('input', onInput);
    d.addEventListener('change', onChange);
    d.addEventListener('submit', (e) => {
      e.preventDefault();
      if (L?.step === 'say') read();
      else if (L?.step === 'review') apply();
    });
    d.addEventListener('keydown', (e) => {
      // Return in a box shouldn’t make the changes.
      if (e.key === 'Enter' && e.target.matches('input:not([type="checkbox"])')) e.preventDefault();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && L?.step === 'say') read();
    });
    d.addEventListener('cancel', (e) => {
      if (L?.busy) e.preventDefault();
    });
    d.addEventListener('close', () => {
      const was = L;
      L = null;
      was?.rec?.abort();
      was?.holdSync?.(false);
    });
  }
  return d;
}

function render(focus) {
  const d = dlg();
  const at = d.querySelector('.log-scroll')?.scrollTop ?? 0;
  d.innerHTML = L.step === 'review' ? reviewHtml() : sayHtml();
  const scroll = d.querySelector('.log-scroll');
  if (scroll) scroll.scrollTop = at;
  if (focus) d.querySelector(focus)?.focus();
}

function syncReview() {
  const btn = dlg().querySelector('[data-log-read]');
  if (btn) btn.disabled = L.busy || !L.text.trim();
}

function sayHtml() {
  const on = Boolean(L.rec);
  return `<form class="dlg log">
      <div class="log-head">
        <h2 id="log-title">Log Updates</h2>
        <p>Say who you saw, where and when, and anything new about them. You’ll check it before anything changes.</p>
      </div>
      <textarea class="input log-text" data-log-text rows="7" aria-label="What happened"${L.busy ? ' disabled' : ''}
        placeholder="Saw Ava and Marco at the design meetup last night. Ava’s moving to Seattle in March. Remind me to send Marco the photos on Friday.">${esc(L.text)}</textarea>
      ${L.error ? `<p class="log-error" role="alert">${esc(L.error)}</p>` : ''}
      <p class="log-hint">An AI service reads this along with your contacts’ names and companies, and your field and list names.</p>
      <div class="dlg-foot">
        ${
          Recognition
            ? `<button type="button" class="btn log-mic${on ? ' on' : ''}" data-log-mic aria-pressed="${on}"${L.busy ? ' disabled' : ''}>${on ? L.icons.stop : L.icons.mic} ${on ? 'Stop' : 'Talk'}</button>`
            : ''
        }
        <span class="grow"></span>
        <button type="button" class="btn" data-log-cancel>Cancel</button>
        <button class="btn primary" data-log-read${L.busy || !L.text.trim() ? ' disabled' : ''}>${L.busy ? 'Reading…' : 'Review'}</button>
      </div>
    </form>`;
}

async function read() {
  if (!L || L.busy) return;
  const mine = L;
  await stopListening();
  if (L !== mine || !mine.text.trim()) return;
  mine.busy = true;
  mine.error = '';
  render();
  try {
    const r = await mine.api('/updates/parse', { method: 'POST', body: { text: mine.text, today: isoDay(), accountId: mine.accountId } });
    if (L !== mine) return;
    mine.busy = false;
    if (!r.people.length) {
      mine.error = r.unclear.length ? `Couldn’t tell what to do with: ${r.unclear.map((x) => `“${x}”`).join(', ')}` : 'Didn’t find any updates in that. Try naming who you saw or what changed.';
      return render('[data-log-text]');
    }
    mine.unclear = r.unclear;
    mine.people = r.people.map((p, i) => {
      const contactId = p.contactId && mine.contactById(p.contactId) ? p.contactId : null;
      return {
        ...p,
        key: i,
        contactId,
        others: p.others.filter((id) => mine.contactById(id)),
        create: !contactId && p.isNew,
        picking: !contactId && !p.isNew,
        query: contactId || p.isNew || p.others.length ? '' : p.heard,
        changes: p.changes.map((c) => ({ ...c, on: true })),
      };
    });
    mine.step = 'review';
    render();
  } catch (e) {
    if (L !== mine) return;
    mine.busy = false;
    mine.error = e.message || 'Something went wrong.';
    render('[data-log-text]');
  }
}

// ---------------------------------------------------------------- review

const nameOf = (c) => c.displayName || [c.givenName, c.familyName].filter(Boolean).join(' ') || c.organization || c.email || 'No name';
const typedName = (p) => [p.givenName, p.familyName].map((s) => s.trim()).filter(Boolean).join(' ');
/** Knows who it’s for, and has something to do. */
const ready = (p) => (p.contactId || p.create) && !p.picking && (p.create || p.changes.some((c) => c.on));

function avatar(c) {
  const initials = (c.givenName?.[0] ?? '') + (c.familyName?.[0] ?? '') || nameOf(c)[0];
  return `<span class="bulk-av">${c.photoUrl ? `<img src="${esc(c.photoUrl)}" alt="">` : esc(initials.toUpperCase())}</span>`;
}

function whoHtml(p) {
  if (p.picking) {
    const q = p.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = q.length ? L.contacts().filter((c) => q.every((t) => nameOf(c).toLowerCase().includes(t))) : [];
    const list = [...new Set([...(q.length ? [] : p.others.map(L.contactById)), ...found])].filter(Boolean).slice(0, 6);
    return `<div class="log-pick">
        <div class="log-pick-top"><span>Who is <b>“${esc(p.heard)}”</b>?</span><span class="grow"></span>
          <button type="button" class="icon-btn" data-log-drop="${p.key}" aria-label="Leave out ${esc(p.heard)}" title="Leave out">${L.icons.x}</button></div>
        <input class="input" type="search" data-log-q="${p.key}" value="${esc(p.query)}" placeholder="Search your contacts" autocomplete="off" aria-label="Who is ${esc(p.heard)}?">
        <div class="log-results">${list
          .map((c) => `<button type="button" class="log-result" data-log-who="${p.key}" data-id="${esc(c.id)}">${avatar(c)}<b>${esc(nameOf(c))}</b>${c.organization && c.organization !== nameOf(c) ? ` <span>${esc(c.organization)}</span>` : ''}</button>`)
          .join('')}<button type="button" class="log-result" data-log-create="${p.key}"><span class="bulk-av log-plus">${L.icons.plus}</span><b>New contact</b> <span>${esc(typedName(p) || p.heard)}</span></button></div>
      </div>`;
  }
  const c = p.contactId && L.contactById(p.contactId);
  const who = p.create && !c
    ? `<span class="bulk-av log-plus">${L.icons.plus}</span>
       <input class="input" data-log-name="givenName" data-key="${p.key}" value="${esc(p.givenName)}" placeholder="First name" aria-label="First name">
       <input class="input" data-log-name="familyName" data-key="${p.key}" value="${esc(p.familyName)}" placeholder="Last name" aria-label="Last name">
       <span class="log-new">New</span>`
    : `${avatar(c ?? {})}<span class="log-name"><b>${esc(nameOf(c ?? {}))}</b>${c?.organization && c.organization !== nameOf(c) ? ` <span>${esc(c.organization)}</span>` : ''}</span>`;
  return `<div class="log-who">${who}<span class="grow"></span>
      <button type="button" class="btn small" data-log-change="${p.key}">${p.create && !c ? 'Not New?' : 'Not Them?'}</button>
      <button type="button" class="icon-btn" data-log-drop="${p.key}" aria-label="Leave out ${esc(p.heard)}" title="Leave out">${L.icons.x}</button></div>`;
}

/** What’s there now that a change replaces, if anything. */
function current(p, c) {
  const row = p.contactId && L.contactById(p.contactId);
  if (!row) return '';
  if (c.kind === 'company') return row.organization;
  if (c.kind === 'title') return row.title;
  if (c.kind === 'field') return row.fields[c.fieldId] ?? '';
  return '';
}

function changeHtml(p, c, i) {
  const field = c.kind === 'field' ? L.fieldById(c.fieldId) : null;
  const at = `data-key="${p.key}" data-i="${i}"`;
  const box = (part, type, value, label, extra = '') => `<input class="input" type="${type}" ${at} data-part="${part}" value="${esc(value)}" aria-label="${esc(label)}"${extra}>`;
  const label = {
    seen: 'Last seen', note: 'Note', company: 'Company', title: 'Job title', phone: 'Add phone', email: 'Add email', list: 'Add to list', reminder: 'Remind me',
  }[c.kind] ?? `${c.add && current(p, c) ? 'Add to ' : ''}${field?.label ?? 'Field'}`;
  let control;
  let hint = '';
  if (c.kind === 'seen') {
    control = `${box('date', 'date', c.date, 'Day you saw them', ` max="${isoDay()}"`)}${box('value', 'text', c.value, 'Where', ' placeholder="Where"')}`;
    const f = L.fieldByKey('last_seen');
    const last = f && p.contactId ? L.contactById(p.contactId)?.fields[f.id] : '';
    if (last && last > c.date) hint = `You’ve seen them since, so Last seen stays ${showDay(last)}.`;
  } else if (c.kind === 'reminder') {
    control = `${box('when', 'datetime-local', `${c.date}T${c.time}`, 'When')}${box('value', 'text', c.value, 'Remind me to', ' placeholder="What about"')}`;
  } else if (c.kind === 'list') control = `<span class="log-fixed">${esc(c.listName)}</span>`;
  else if (field?.type === 'checkbox') control = `<span class="log-fixed">${c.value === '1' ? 'Yes' : 'No'}</span>`;
  else if (c.kind === 'note' || field?.type === 'longtext') control = `<textarea class="input" rows="2" ${at} data-part="value" aria-label="${esc(label)}">${esc(c.value)}</textarea>`;
  else control = box('value', field?.type === 'date' ? 'date' : 'text', c.value, label);
  if (!hint && !c.add && ['company', 'title', 'field'].includes(c.kind) && field?.type !== 'checkbox') {
    const was = current(p, c);
    if (was && was.trim() !== c.value.trim()) hint = `Replaces ${field?.type === 'date' ? showDay(was) : `“${was.length > 80 ? `${was.slice(0, 80)}…` : was}”`}`;
  }
  return `<div class="log-change${c.on ? '' : ' off'}">
      <label class="log-label"><input type="checkbox" ${at} data-log-on${c.on ? ' checked' : ''}> ${esc(label)}</label>
      <div class="log-value">${control}${hint ? `<span class="log-was">${esc(hint)}</span>` : ''}</div>
    </div>`;
}

function reviewHtml() {
  const n = L.people.filter(ready).length;
  const asking = L.people.filter((p) => p.picking).length;
  return `<form class="dlg log">
      <div class="log-head">
        <h2 id="log-title">Check ${plural(L.people.length, 'Person', 'People')}</h2>
        <p>${asking ? `${plural(asking, 'name needs', 'names need')} your help. ` : ''}Fix or untick anything that’s wrong.</p>
      </div>
      <div class="log-scroll"${L.busy ? ' inert' : ''}>
        ${L.people
          .map((p) => `<section class="log-person" data-person="${p.key}">${whoHtml(p)}${p.changes.map((c, i) => changeHtml(p, c, i)).join('')}${p.error ? `<p class="log-error" role="alert">${esc(p.error)}</p>` : ''}</section>`)
          .join('')}
        ${L.unclear.length ? `<div class="log-unclear"><b>Not logged</b>${L.unclear.map((x) => `<span>“${esc(x)}”</span>`).join('')}</div>` : ''}
      </div>
      ${L.error ? `<p class="log-error" role="alert">${esc(L.error)}</p>` : ''}
      <div class="dlg-foot">
        <button type="button" class="btn" data-log-back${L.busy || L.started ? ' disabled' : ''}>Back</button>
        <span class="grow"></span>
        <button type="button" class="btn" data-log-cancel${L.busy ? ' disabled' : ''}>Cancel</button>
        <button class="btn primary" data-log-apply${L.busy || !n ? ' disabled' : ''}>${L.busy ? `Updating ${Math.min(L.done + 1, L.total)} of ${L.total}…` : n ? `Update ${plural(n, 'Person', 'People')}` : 'Update'}</button>
      </div>
    </form>`;
}

const person = (key) => L.people.find((p) => p.key === Number(key));

function onInput(e) {
  const t = e.target;
  const d = t.dataset;
  if ('logText' in d) {
    L.text = t.value;
    // Typing over what’s being heard: stop listening rather than overwrite it.
    if (L.rec) {
      const { rec } = L;
      L.rec = null;
      L.wants = false;
      rec.abort();
      const mic = dlg().querySelector('[data-log-mic]');
      if (mic) {
        mic.classList.remove('on');
        mic.setAttribute('aria-pressed', 'false');
        mic.innerHTML = `${L.icons.mic} Talk`;
      }
    }
    syncReview();
  } else if ('logQ' in d) {
    const p = person(d.logQ);
    p.query = t.value;
    const at = t.selectionStart;
    render();
    const box = dlg().querySelector(`[data-log-q="${p.key}"]`);
    box?.focus();
    box?.setSelectionRange(at, at);
  } else if ('logName' in d) person(d.key)[d.logName] = t.value;
  else if (d.part === 'value') {
    const c = person(d.key).changes[d.i];
    c.before ??= c.value;
    c.value = t.value;
  }
}

function onChange(e) {
  const t = e.target;
  const d = t.dataset;
  if ('logOn' in d) {
    person(d.key).changes[d.i].on = t.checked;
    return render(`[data-log-on][data-key="${d.key}"][data-i="${d.i}"]`);
  }
  if (!d.part) return;
  const c = person(d.key).changes[d.i];
  if (d.part === 'when') {
    [c.date, c.time] = t.value ? t.value.split('T') : ['', ''];
    return;
  }
  // One event, several people: fixing its name or day for one fixes it for everyone it was the same for.
  const key = d.part === 'date' ? 'date' : 'value';
  const was = key === 'date' ? c.date : c.before ?? c.value;
  c[key] = t.value;
  delete c.before;
  if (c.kind !== 'seen' || was === c[key]) return;
  let others = 0;
  for (const p of L.people) for (const x of p.changes) if (x !== c && x.kind === 'seen' && x[key] === was && (key === 'value' || x.value === c.value)) (x[key] = c[key]), others++;
  if (others) {
    // After the click that ended the edit has landed.
    const mine = L;
    setTimeout(() => L === mine && !L.busy && L.step === 'review' && !dlg().contains(document.activeElement?.closest?.('.input')) && render(), 150);
    for (const el of dlg().querySelectorAll(`[data-part="${d.part}"]`)) {
      const x = person(el.dataset.key)?.changes[el.dataset.i];
      if (x?.kind === 'seen') el.value = x[key];
    }
  }
}

function onClick(e) {
  const t = e.target.closest('button');
  if (!t || !L) return;
  const d = t.dataset;
  if ('logCancel' in d) return dlg().close();
  if ('logMic' in d) return L.rec ? void stopListening() : listen();
  if ('logBack' in d) {
    L.step = 'say';
    L.error = '';
    return render('[data-log-text]');
  }
  if ('logDrop' in d) {
    L.people = L.people.filter((p) => p !== person(d.logDrop));
    if (L.people.length) return render();
    if (L.started) return dlg().close();
    L.step = 'say';
    return render('[data-log-text]');
  }
  const p = person(d.logChange ?? d.logWho ?? d.logCreate);
  if (!p) return;
  if ('logChange' in d) {
    if (p.contactId) p.others = [...new Set([...p.others, p.contactId])];
    p.picking = true;
    p.query = '';
    return render(`[data-log-q="${p.key}"]`);
  }
  p.picking = false;
  p.error = '';
  p.create = 'logCreate' in d;
  p.contactId = p.create ? null : d.id;
  if (p.create && !typedName(p)) {
    const [first, ...rest] = p.heard.split(/\s+/);
    p.givenName = first ?? '';
    p.familyName = rest.join(' ');
  }
  render();
}

// ---------------------------------------------------------------- making the changes

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Google turns away bursts of writes; wait and try again a few times. */
async function patiently(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if ((e.status !== 429 && e.status !== 503) || attempt >= 3) throw e;
      await wait(1500 * 2 ** attempt);
    }
  }
}

function toSend(p, c) {
  const out = { kind: c.kind, value: c.value.trim(), date: c.date, fieldId: c.fieldId, add: c.add, listId: c.listId };
  if (c.kind === 'reminder') out.at = new Date(`${c.date}T${c.time}`).getTime();
  if (!p.create && ['company', 'title', 'field'].includes(c.kind) && !c.add) out.was = current(p, c);
  return out;
}

async function apply() {
  const mine = L;
  const people = mine.people.filter(ready);
  if (!people.length || mine.busy) return;
  for (const p of people) {
    p.error = '';
    if (p.create && !typedName(p)) p.error = 'Give them a name.';
    for (const c of p.changes) {
      if (!c.on) continue;
      if (c.kind === 'seen' && !c.date) p.error = 'Pick the day you saw them.';
      else if (c.kind === 'reminder' && !(c.date && c.time)) p.error = 'Pick a time for the reminder.';
      else if (['note', 'company', 'title', 'phone', 'email'].includes(c.kind) && !c.value.trim()) p.error = 'Something here is blank. Fill it in or untick it.';
    }
  }
  if (people.some((p) => p.error)) return render();
  Object.assign(mine, { busy: true, started: true, error: '', done: 0, total: people.length });
  render();
  mine.holdSync?.(true);
  const ids = [];
  const before = new Set(mine.contacts().map((c) => c.id));
  let made = 0;
  let stop = false;
  for (const p of people) {
    if (stop) break;
    try {
      if (p.create && !p.contactId) {
        const c = await patiently(() =>
          mine.api('/contacts', { method: 'POST', body: { accountId: mine.accountId, edit: { givenName: p.givenName.trim(), familyName: p.familyName.trim() } } }));
        p.contactId = c.id;
      }
      const on = p.changes.filter((c) => c.on);
      if (on.length) {
        const r = await patiently(() => mine.api('/updates/apply', { method: 'POST', body: { contactId: p.contactId, changes: on.map((c) => toSend(p, c)) } }));
        const done = new Set(r.done.map((i) => on[i]));
        p.changes = p.changes.filter((c) => !done.has(c));
        p.error = r.error ?? '';
      }
      ids.push(p.contactId);
      if (!p.error) {
        p.finished = true;
        made++;
      }
    } catch (e) {
      p.error = e.message || 'Couldn’t make these changes.';
      if (e.code === 'signed_out' || e.code === 'reauth') stop = true;
    }
    mine.done++;
    if (L === mine) {
      const btn = dlg().querySelector('[data-log-apply]');
      if (btn) btn.textContent = `Updating ${Math.min(mine.done + 1, mine.total)} of ${mine.total}…`;
    }
  }
  mine.holdSync?.(false);
  await mine.onDone?.(ids);
  // An error can come back after Google already made the contact: use that one, not a second copy.
  for (const p of people) {
    if (!p.create || p.contactId) continue;
    const there = mine.contacts().find((c) => !before.has(c.id) && nameOf(c).toLowerCase() === typedName(p).toLowerCase());
    if (there) p.contactId = there.id;
  }
  if (L !== mine) return;
  mine.busy = false;
  // Someone you still have to place, or whose changes didn’t all go through, stays.
  mine.people = mine.people.filter((p) => !p.finished && (p.picking || p.error));
  const toast = `Updated ${plural(made, 'person', 'people')}.`;
  if (!mine.people.length) {
    dlg().close();
    return mine.toast(toast);
  }
  mine.error = made ? `${toast} ${plural(mine.people.length, 'person is', 'people are')} left.` : '';
  render();
}

/**
 * Open the dialog.
 * deps: api, toast, icons, accountId (where new people go), contacts() → table rows,
 * contactById(id), fieldById(id), fieldByKey(key), holdSync, onDone(ids of people changed).
 */
export function openLog(deps) {
  L = { ...deps, step: 'say', text: '', people: [], unclear: [], busy: false, started: false, error: '', rec: null, wants: false };
  render();
  dlg().showModal();
  dlg().querySelector('[data-log-text]')?.focus();
}
