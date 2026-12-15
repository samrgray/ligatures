// Bulk add: paste a pile of people (or open a file of them), check what Ligatures made of it,
// decide about the ones you may already have, then add them, optionally to a new list.
// The server reads the text (POST /contacts/parse); each person is then created like New Contact.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Optional columns, in the order the server reports them. First and last name always show. */
const COLUMNS = {
  emails: 'Email',
  phones: 'Phone',
  organization: 'Company',
  title: 'Job Title',
  urls: 'Website',
  notes: 'Notes',
};
const MULTI = new Set(['emails', 'phones', 'urls']);
const REASON = { email: 'Same email as', phone: 'Same phone number as', name: 'Same name as' };

/** “Imported Dec 15, 2026”, or “… (2)” if you’ve already imported today. */
export function defaultListName(existingNames, date = new Date()) {
  const base = `Imported ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

let B = null; // the open dialog’s state

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const toAdd = () => B.people.filter((p) => !p.skip);

function dlg() {
  let d = document.getElementById('bulk-dlg');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'bulk-dlg';
    d.className = 'bulk-dlg';
    d.setAttribute('aria-labelledby', 'bulk-title');
    document.body.append(d);
    d.addEventListener('click', onClick);
    d.addEventListener('input', onInput);
    d.addEventListener('change', onChange);
    d.addEventListener('submit', (e) => {
      e.preventDefault();
      if (B?.step === 'paste') read();
      else if (B?.step === 'review') add();
    });
    d.addEventListener('cancel', (e) => {
      if (B?.busy) e.preventDefault();
    });
    d.addEventListener('close', () => {
      B?.holdSync?.(false);
      B = null;
    });
  }
  return d;
}

function render(focus) {
  const d = dlg();
  d.classList.toggle('wide', B.step === 'review');
  d.innerHTML = B.step === 'review' ? reviewHtml() : pasteHtml();
  if (focus) d.querySelector(focus)?.focus();
}

// ---------------------------------------------------------------- step 1: where they come from

function pasteHtml() {
  const file = B.how === 'file';
  return `<form class="dlg bulk">
      <h2 id="bulk-title">Bulk Add</h2>
      <div class="seg" role="group" aria-label="How to add">
        <button type="button" data-bulk-how="paste" aria-pressed="${!file}">Paste Text</button>
        <button type="button" data-bulk-how="file" aria-pressed="${file}">Open File</button>
      </div>
      ${
        file
          ? `<label class="bulk-drop">
              <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values" data-bulk-file hidden>
              <span>${B.fileName ? esc(B.fileName) : 'Choose a CSV or text file'}</span>
              <span class="bulk-hint">A spreadsheet saved as CSV, or Google Contacts’ export, works best.</span>
            </label>`
          : `<textarea class="input bulk-text" data-bulk-text rows="10" spellcheck="false" aria-label="People to add"
              placeholder="Names, emails, phone numbers, companies, in any layout: one person per line, a spreadsheet, or an email’s To line.">${esc(B.text)}</textarea>`
      }
      ${B.error ? `<p class="bulk-error" role="alert">${esc(B.error)}</p>` : ''}
      <div class="dlg-foot">
        <button type="button" class="btn" data-bulk-cancel>Cancel</button>
        <button class="btn primary"${B.busy || !(file ? B.fileText : B.text.trim()) ? ' disabled' : ''}>${B.busy ? 'Reading…' : 'Review'}</button>
      </div>
    </form>`;
}

async function read() {
  const text = B.how === 'file' ? B.fileText : B.text;
  if (!text?.trim() || B.busy) return;
  B.busy = true;
  B.error = '';
  render();
  try {
    const r = await B.api('/contacts/parse', { method: 'POST', body: { text } });
    B.busy = false;
    if (!r.people.length) {
      B.error = 'Couldn’t find anyone in that. Try one person per line, with a name, email or phone number.';
      return render(B.how === 'file' ? null : '[data-bulk-text]');
    }
    B.fields = r.fields;
    B.people = r.people.map((p, i) => ({
      ...p,
      key: i,
      matches: (p.matches ?? []).filter((m) => B.contactById(m.id)),
      // Someone you may already have is left out unless you say otherwise.
      skip: (p.matches ?? []).some((m) => B.contactById(m.id)),
    }));
    B.step = 'review';
    render('.bulk-table input');
  } catch (e) {
    B.busy = false;
    B.error = e.message || 'Something went wrong.';
    render();
  }
}

// ---------------------------------------------------------------- step 2: review

function existingHtml(m) {
  const c = B.contactById(m.id);
  if (!c) return '';
  const name = c.displayName || [c.givenName, c.familyName].filter(Boolean).join(' ') || c.email || c.phone || 'No name';
  const initials = (c.givenName?.[0] ?? '') + (c.familyName?.[0] ?? '') || name[0];
  const bits = [c.email, c.phone, [c.title, c.organization].filter(Boolean).join(', ')].filter(Boolean);
  return `<span class="bulk-who">
      <span class="bulk-av">${c.photoUrl ? `<img src="${esc(c.photoUrl)}" alt="">` : esc(initials.toUpperCase())}</span>
      <span class="bulk-who-text"><b>${esc(name)}</b>${bits.length ? ` <span>${bits.map(esc).join(' · ')}</span>` : ''}</span>
    </span>`;
}

function cellValue(p, f) {
  return MULTI.has(f) ? p[f].join(', ') : p[f];
}

function reviewHtml() {
  const cols = [['givenName', 'First Name'], ['familyName', 'Last Name'], ...B.fields.map((f) => [f, COLUMNS[f]])];
  const n = toAdd().length;
  const dupes = B.people.filter((p) => p.matches.length).length;
  const rows = B.people
    .map((p) => {
      const cells = cols
        .map(([f, label]) => {
          const tag = f === 'notes' ? 'textarea rows="1"' : 'input';
          const val = cellValue(p, f);
          return `<td><${tag} class="bulk-cell" data-key="${p.key}" data-f="${f}" aria-label="${esc(label)}"${
            f === 'notes' ? `>${esc(val)}</textarea>` : ` value="${esc(val)}"${p.skip ? ' tabindex="-1"' : ''}>`
          }</td>`;
        })
        .join('');
      const dup = p.matches.length
        ? `<tr class="bulk-dup${p.skip ? ' skipped' : ''}"><td colspan="${cols.length + 1}">
            <div class="bulk-dup-row">
              <span class="bulk-dup-label">${esc(REASON[p.matches[0].reason] ?? 'Looks like')}</span>
              ${existingHtml(p.matches[0])}
              ${p.matches.length > 1 ? `<span class="bulk-more">and ${plural(p.matches.length - 1, 'other', 'others')}</span>` : ''}
              <span class="grow"></span>
              <span class="seg" role="group" aria-label="What to do with this person">
                <button type="button" data-bulk-skip="${p.key}" aria-pressed="${p.skip}">Ignore</button>
                <button type="button" data-bulk-keep="${p.key}" aria-pressed="${!p.skip}">Add Anyway</button>
              </span>
            </div>
          </td></tr>`
        : '';
      const failed = p.error ? `<tr class="bulk-failed"><td colspan="${cols.length + 1}">${esc(p.error)}</td></tr>` : '';
      return `<tr class="bulk-row${p.skip ? ' skipped' : ''}${p.matches.length ? ' has-dup' : ''}">${cells}
          <td class="bulk-x"><button type="button" class="icon-btn" data-bulk-remove="${p.key}" aria-label="Remove this person" title="Remove">${B.icons.x}</button></td>
        </tr>${dup}${failed}`;
    })
    .join('');
  const busy = B.busy;
  return `<form class="dlg bulk">
      <div class="bulk-head">
        <h2 id="bulk-title">Review ${plural(B.people.length, 'Person', 'People')}</h2>
        <p>${dupes ? `${plural(dupes, 'looks', 'look')} like someone you already have. ` : ''}Fix anything Ligatures got wrong; nothing is added until you choose Add.</p>
      </div>
      <div class="bulk-scroll"${busy ? ' inert' : ''}>
        <table class="bulk-table">
          <thead><tr>${cols.map(([, label]) => `<th>${esc(label)}</th>`).join('')}<th class="bulk-x"><span class="sr">Remove</span></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="bulk-list"${busy ? ' inert' : ''}>
        <label class="check-row"><input type="checkbox" data-bulk-list${B.list.on ? ' checked' : ''}> Add them to a new list</label>
        <input class="input" data-bulk-list-name aria-label="New list’s name" value="${esc(B.list.name)}"${B.list.on ? '' : ' disabled'}>
      </div>
      ${B.error ? `<p class="bulk-error" role="alert">${esc(B.error)}</p>` : ''}
      <div class="dlg-foot">
        <button type="button" class="btn" data-bulk-back${busy ? ' disabled' : ''}>Back</button>
        <span class="grow"></span>
        <button type="button" class="btn" data-bulk-cancel${busy ? ' disabled' : ''}>Cancel</button>
        <button class="btn primary" data-bulk-add${busy || !n ? ' disabled' : ''}>${
          busy ? `Adding ${Math.min(B.done + 1, B.total)} of ${B.total}…` : n ? `Add ${plural(n, 'Person', 'People')}` : 'Add'
        }</button>
      </div>
    </form>`;
}

function person(key) {
  return B.people.find((p) => p.key === Number(key));
}

function setCell(el) {
  const p = person(el.dataset.key);
  if (!p) return;
  const f = el.dataset.f;
  p[f] = MULTI.has(f) ? el.value.split(/\s*[,;]\s*/).map((s) => s.trim()).filter(Boolean) : el.value;
}

function onInput(e) {
  const t = e.target;
  if ('bulkText' in t.dataset) {
    B.text = t.value;
    const btn = dlg().querySelector('.btn.primary');
    if (btn) btn.disabled = !B.text.trim();
  } else if (t.dataset.f) setCell(t);
  else if ('bulkListName' in t.dataset) B.list.name = t.value;
}

async function onChange(e) {
  const t = e.target;
  if ('bulkList' in t.dataset) {
    B.list.on = t.checked;
    const name = dlg().querySelector('[data-bulk-list-name]');
    if (name) name.disabled = !t.checked;
  } else if ('bulkFile' in t.dataset) {
    const file = t.files?.[0];
    if (!file) return;
    if (file.size > 2_000_000) {
      B.error = 'That file is too big. Try one under 2 MB.';
      return render();
    }
    B.fileName = file.name;
    B.fileText = await file.text();
    B.error = '';
    read();
  }
}

function onClick(e) {
  const t = e.target.closest('button');
  if (!t || !B) return;
  if (t.dataset.bulkHow) {
    B.how = t.dataset.bulkHow;
    B.error = '';
    return render(B.how === 'paste' ? '[data-bulk-text]' : '[data-bulk-how="file"]');
  }
  if ('bulkCancel' in t.dataset) return dlg().close();
  if ('bulkBack' in t.dataset) {
    B.step = 'paste';
    B.error = '';
    return render(B.how === 'paste' ? '[data-bulk-text]' : null);
  }
  const key = t.dataset.bulkSkip ?? t.dataset.bulkKeep ?? t.dataset.bulkRemove;
  if (key === undefined) return;
  const p = person(key);
  if (!p) return;
  if (t.dataset.bulkRemove !== undefined) {
    B.people = B.people.filter((x) => x !== p);
    if (!B.people.length) {
      B.step = 'paste';
      return render();
    }
  } else p.skip = t.dataset.bulkSkip !== undefined;
  render(t.dataset.bulkRemove !== undefined ? null : `[data-bulk-${t.dataset.bulkSkip !== undefined ? 'skip' : 'keep'}="${p.key}"]`);
}

// ---------------------------------------------------------------- step 3: adding

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function editFor(p, groups) {
  const labeled = (list, label) => list.map((value) => ({ value, label }));
  return {
    givenName: p.givenName.trim(),
    familyName: p.familyName.trim(),
    organization: p.organization.trim(),
    title: p.title.trim(),
    emails: labeled(p.emails, 'other'),
    phones: labeled(p.phones, 'mobile'),
    urls: labeled(p.urls, 'homepage'),
    notes: p.notes.trim(),
    groups,
  };
}

/** Google turns away bursts of writes; wait and try again a few times. */
async function create(edit) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await B.api('/contacts', { method: 'POST', body: { accountId: B.accountId, edit } });
    } catch (e) {
      const busy = e.status === 429 || e.status === 503 || /quota|rate|too many/i.test(e.message || '');
      if (!busy || attempt >= 4) throw e;
      await wait(1500 * 2 ** attempt);
    }
  }
}

async function add() {
  const people = toAdd();
  if (!people.length || B.busy) return;
  // Everyone needs something to go by.
  const nameless = people.find((p) => !p.givenName.trim() && !p.familyName.trim() && !p.organization.trim());
  if (nameless) {
    B.error = 'Everyone needs a name or a company. Fill in the highlighted rows, or remove them.';
    for (const p of B.people) p.missing = p === nameless || (!p.skip && !p.givenName.trim() && !p.familyName.trim() && !p.organization.trim());
    render();
    markMissing();
    return;
  }
  const listName = B.list.name.trim().replace(/\s+/g, ' ');
  if (B.list.on && !listName) {
    B.error = 'Give the new list a name, or turn it off.';
    return render('[data-bulk-list-name]');
  }
  B.busy = true;
  B.error = '';
  B.done = 0;
  B.total = people.length;
  render();
  const d = dlg();
  let list = B.createdList;
  try {
    if (B.list.on && !list) {
      const r = await B.api('/lists', { method: 'POST', body: { action: 'create', accountId: B.accountId, name: listName } });
      list = B.createdList = r.group;
      B.onList?.(B.accountId, r);
    }
  } catch (e) {
    B.busy = false;
    B.error = e.message || 'Couldn’t make the list.';
    return render();
  }
  const groups = [list?.id, B.viewList?.id].filter(Boolean);
  const added = [];
  const before = new Set(B.allIds?.() ?? []);
  B.holdSync?.(true);
  for (const p of people) {
    try {
      const c = await create(editFor(p, groups));
      added.push(c.id);
      p.added = true;
    } catch (e) {
      if (e.code === 'signed_out' || e.code === 'reauth') {
        p.error = e.message;
        break;
      }
      p.error = e.message || 'Couldn’t add this person.';
    }
    B.done++;
    if (!B) return; // closed (holdSync was released by the dialog closing)
    const btn = d.querySelector('[data-bulk-add]');
    if (btn) btn.textContent = `Adding ${Math.min(B.done + 1, B.total)} of ${B.total}…`;
  }
  B.holdSync?.(false);
  B.busy = false;
  await B.onAdded?.({ ids: added, list: list ? { accountId: B.accountId, id: list.id, name: list.name } : null });
  // An error can come back after Google already made the contact. Anyone who’s now in your
  // contacts counts as added, so trying again can’t make a second copy.
  for (const p of people) if (!p.added && B.isThere?.(p, before)) p.added = true;
  const failed = people.filter((p) => !p.added);
  if (!failed.length) {
    const toast = B.toast;
    d.close();
    toast?.(`Added ${plural(added.length, 'person', 'people')}${list ? ` to “${list.name}”` : ''}.`);
    return;
  }
  // Keep only who didn’t make it, to fix and try again.
  B.people = B.people.filter((p) => failed.includes(p));
  B.error = added.length
    ? `Added ${plural(added.length, 'person', 'people')}${list ? ` to “${list.name}”` : ''}. ${plural(failed.length, 'person', 'people')} couldn’t be added.`
    : `Couldn’t add ${failed.length === 1 ? 'this person' : 'these people'}.`;
  for (const p of failed) if (!p.error) p.error = 'Not added.';
  render();
}

function markMissing() {
  for (const p of B.people) {
    if (!p.missing) continue;
    for (const f of ['givenName', 'familyName']) dlg().querySelector(`[data-key="${p.key}"][data-f="${f}"]`)?.classList.add('missing');
  }
  dlg().querySelector('.bulk-cell.missing')?.focus();
}

/**
 * Open the dialog.
 * deps: api, toast, contactById(id) → table row, accountId, listNames (in that account),
 * viewList ({ id, name } of the list you’re looking at, which new people also join), icons,
 * onList(accountId, listResult) after the list is made, onAdded({ ids, list }) at the end.
 */
export function openBulkAdd(deps) {
  B = {
    ...deps,
    step: 'paste',
    how: 'paste',
    text: '',
    fileText: '',
    fileName: '',
    people: [],
    fields: [],
    list: { on: true, name: defaultListName(deps.listNames ?? []) },
    busy: false,
    error: '',
  };
  render();
  dlg().showModal();
  dlg().querySelector('[data-bulk-text]')?.focus();
}
