// Export the people you’ve ticked: choose what to include and how to separate it, see it, then
// copy it or download a file. Everything happens in the browser, from the contacts already loaded.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const EXPORT_FIELDS = [
  ['given', 'First name', (c) => c.givenName || ''],
  ['family', 'Last name', (c) => c.familyName || ''],
  ['phone', 'Phone', (c) => c.phone || ''],
  ['email', 'Email', (c) => c.email || ''],
];

export const EXPORT_FORMATS = [
  ['csv', 'Comma-separated', 'csv'],
  ['tsv', 'Tab-separated', 'tsv'],
  ['semicolon', 'Semicolon-separated', 'csv'],
  ['lines', 'One per line', 'txt'],
];

const KEY = 'ligature-export';
function saved() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      fields: Array.isArray(o.fields) ? o.fields.filter((f) => EXPORT_FIELDS.some(([id]) => id === f)) : EXPORT_FIELDS.map(([id]) => id),
      format: EXPORT_FORMATS.some(([id]) => id === o.format) ? o.format : 'csv',
      header: o.header !== false,
    };
  } catch {
    return { fields: EXPORT_FIELDS.map(([id]) => id), format: 'csv', header: true };
  }
}
function save(o) {
  try {
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    /* per-browser convenience only */
  }
}

/** The people as text, in the chosen format. */
export function exportText(people, { fields, format, header }) {
  const cols = EXPORT_FIELDS.filter(([id]) => fields.includes(id));
  if (!cols.length) return '';
  if (format === 'lines') {
    // Each person’s values on their own lines, a blank line between people.
    return people
      .map((c) => cols.map(([, , get]) => get(c).trim()).filter(Boolean).join('\n'))
      .filter(Boolean)
      .join('\n\n');
  }
  const sep = format === 'tsv' ? '\t' : format === 'semicolon' ? ';' : ',';
  const cell = (v) => {
    v = String(v ?? '');
    if (format === 'tsv') return v.replace(/[\t\r\n]+/g, ' ');
    return /["\r\n]/.test(v) || v.includes(sep) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const rows = people.map((c) => cols.map(([, , get]) => cell(get(c))).join(sep));
  if (header) rows.unshift(cols.map(([, label]) => cell(label)).join(sep));
  return rows.join('\n');
}

let ctx = null; // { people, toast }

function render() {
  const dlg = document.getElementById('export-dlg');
  const o = saved();
  const text = exportText(ctx.people, o);
  const n = ctx.people.length;
  const delimited = o.format !== 'lines';
  dlg.innerHTML = `<form method="dialog" class="dlg export">
      <h2 id="export-title">Export ${n} ${n === 1 ? 'Person' : 'People'}</h2>
      <div class="export-opts">
        <fieldset>
          <legend>Include</legend>
          ${EXPORT_FIELDS.map(
            ([id, label]) => `<label class="check-row"><input type="checkbox" data-export-field="${id}"${o.fields.includes(id) ? ' checked' : ''}> ${esc(label)}</label>`,
          ).join('')}
        </fieldset>
        <fieldset>
          <legend>Format</legend>
          ${EXPORT_FORMATS.map(
            ([id, label]) => `<label class="check-row"><input type="radio" name="export-format" data-export-format="${id}"${o.format === id ? ' checked' : ''}> ${esc(label)}</label>`,
          ).join('')}
          <label class="check-row export-header"${delimited ? '' : ' hidden'}><input type="checkbox" data-export-header${o.header ? ' checked' : ''}> Column names on the first line</label>
        </fieldset>
      </div>
      <textarea class="input export-preview" readonly spellcheck="false" aria-label="What will be exported" rows="9">${esc(text)}</textarea>
      <div class="dlg-foot">
        <button type="button" class="btn" data-export-copy${text ? '' : ' disabled'}>Copy</button>
        <button type="button" class="btn" data-export-download${text ? '' : ' disabled'}>Download File</button>
        <span class="grow"></span>
        <button class="btn primary" value="close">Done</button>
      </div>
    </form>`;
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.querySelector('#export-dlg .export-preview');
    ta?.select();
    return document.execCommand?.('copy') ?? false;
  }
}

function download(text, format) {
  const ext = EXPORT_FORMATS.find(([id]) => id === format)?.[2] ?? 'txt';
  const type = ext === 'csv' ? 'text/csv' : ext === 'tsv' ? 'text/tab-separated-values' : 'text/plain';
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `contacts-${new Date().toISOString().slice(0, 10)}.${ext}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** people: contact rows (givenName, familyName, phone, email). */
export function openExport(people, { toast = () => {} } = {}) {
  ctx = { people, toast };
  let dlg = document.getElementById('export-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'export-dlg';
    dlg.className = 'export-dlg';
    dlg.setAttribute('aria-labelledby', 'export-title');
    document.body.append(dlg);
    dlg.addEventListener('change', (e) => {
      const t = e.target;
      const o = saved();
      if (t.dataset.exportField) {
        const on = new Set(o.fields);
        if (t.checked) on.add(t.dataset.exportField);
        else on.delete(t.dataset.exportField);
        o.fields = EXPORT_FIELDS.map(([id]) => id).filter((id) => on.has(id));
      } else if (t.dataset.exportFormat) o.format = t.dataset.exportFormat;
      else if ('exportHeader' in t.dataset) o.header = t.checked;
      else return;
      save(o);
      const focus = t.dataset.exportField ? `[data-export-field="${t.dataset.exportField}"]` : t.dataset.exportFormat ? `[data-export-format="${t.dataset.exportFormat}"]` : '[data-export-header]';
      render();
      dlg.querySelector(focus)?.focus();
    });
    dlg.addEventListener('click', async (e) => {
      const o = saved();
      const text = exportText(ctx.people, o);
      if (e.target.closest('[data-export-copy]')) {
        ctx.toast((await copy(text)) ? 'Copied.' : 'Couldn’t copy. Select the text and copy it.', 2000);
      } else if (e.target.closest('[data-export-download]')) {
        download(text, o.format);
      }
    });
  }
  render();
  dlg.showModal();
}
