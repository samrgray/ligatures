// Merge the people you’ve ticked into one: where they differ (name, job, birthday, notes, photo,
// your fields) you choose what to keep; every phone, email, address, list and so on is combined.
// The server does the work; this is the dialog.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let ctx = null; // { ids, api, toast, done, preview, picks, busy }

const COMBINED = [
  ['phones', 'Phones'],
  ['emails', 'Emails'],
  ['addresses', 'Addresses'],
  ['urls', 'Websites'],
  ['lists', 'Lists'],
];

function render() {
  const dlg = document.getElementById('merge-dlg');
  const { preview: pv, picks } = ctx;
  const n = pv.people.length;
  const others = pv.people.filter((_, i) => i !== pv.keep);
  const choice = (c) => `<fieldset class="merge-choice">
      <legend>${esc(c.label)}</legend>
      ${c.options
        .map(
          (o) => `<label class="merge-opt${c.key === 'notes' ? ' long' : ''}">
            <input type="radio" name="${esc(c.key)}" value="${o.index}"${picks[c.key] === o.index ? ' checked' : ''}>
            ${o.photo ? `<span class="mini-av"><img src="${esc(o.photo)}" alt=""></span>` : ''}
            <span class="merge-text">${esc(o.text)}</span>
          </label>`,
        )
        .join('')}
    </fieldset>`;
  const combined = COMBINED.filter(([k]) => pv.combined[k]?.length)
    .map(([k, label]) => `<div class="merge-row"><dt>${label}</dt><dd>${pv.combined[k].map(esc).join('<br>')}</dd></div>`)
    .join('');
  const real = others.filter((o) => !o.draft).length;
  const one = others.length === 1;
  dlg.innerHTML = `<form method="dialog" class="dlg merge">
      <h2 id="merge-title">Merge ${n} People</h2>
      ${pv.choices.length ? `<p>Choose what to keep where they differ. Everything else is combined.</p>` : ''}
      ${pv.choices.map(choice).join('')}
      ${combined ? `<div class="merge-choice"><div class="merge-legend">Combined</div><dl class="merge-combined">${combined}</dl></div>` : ''}
      <p class="merge-note">${
        real
          ? `One contact stays in Google Contacts with all of this, and ${one ? 'the other is' : `the other ${others.length} are`} deleted from it. Google keeps deleted contacts in its Trash for 30 days.`
          : `One contact stays with all of this, and ${one ? 'the other is' : `the other ${others.length} are`} folded into it.`
      } Your fields, reminders, relationships and recordings move over.</p>
      <div class="dlg-foot">
        <button class="btn" value="cancel">Cancel</button>
        <button type="button" class="btn primary" data-merge-go${ctx.busy ? ' disabled' : ''}>${ctx.busy ? 'Merging…' : 'Merge'}</button>
      </div>
    </form>`;
}

async function load() {
  ctx.preview = await ctx.api('/contacts/merge', { method: 'POST', body: { ids: ctx.ids, preview: true } });
  ctx.picks = Object.fromEntries(ctx.preview.choices.map((c) => [c.key, c.default]));
}

async function go() {
  const dlg = document.getElementById('merge-dlg');
  ctx.busy = true;
  render();
  try {
    const etags = Object.fromEntries(ctx.preview.people.map((p) => [p.id, p.etag]));
    const r = await ctx.api('/contacts/merge', { method: 'POST', body: { ids: ctx.ids, etags, picks: ctx.picks } });
    dlg.close();
    const chosen = ctx.preview.choices.find((c) => c.key === 'name')?.options.find((o) => o.index === ctx.picks.name)?.text;
    const name = chosen ?? ctx.preview.people.find((p) => p.id === r.id)?.name;
    ctx.toast(
      r.changed.length
        ? `Merged ${r.merged.length + 1} people. ${r.changed.length === 1 ? 'One' : r.changed.length} changed in Google meanwhile and ${r.changed.length === 1 ? 'was' : 'were'} left as ${r.changed.length === 1 ? 'it was' : 'they were'}.`
        : `Merged into “${name || 'one contact'}”.`,
      6000,
    );
    await ctx.done(r);
  } catch (e) {
    ctx.busy = false;
    if (e.code === 'conflict') {
      // Someone changed in the meantime: show what’s there now.
      try {
        await load();
      } catch {
        /* the render below still shows the old preview */
      }
      render();
      ctx.toast('Someone here changed since you started. Look it over again.', 5000);
      return;
    }
    render();
    ctx.toast(e.message || 'Couldn’t merge them.', 6000);
  }
}

/** ids: the people to merge (2–10). api: the app’s fetch helper. done(result): after merging. */
export async function openMerge(ids, { api, toast = () => {}, done = async () => {} }) {
  ctx = { ids, api, toast, done, busy: false };
  let dlg = document.getElementById('merge-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'merge-dlg';
    dlg.className = 'merge-dlg';
    dlg.setAttribute('aria-labelledby', 'merge-title');
    document.body.append(dlg);
    dlg.addEventListener('change', (e) => {
      const t = e.target;
      if (t.type === 'radio') ctx.picks[t.name] = Number(t.value);
    });
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-merge-go]') && !ctx.busy) go();
    });
    dlg.addEventListener('cancel', (e) => {
      if (ctx.busy) e.preventDefault();
    });
  }
  try {
    await load();
  } catch (e) {
    toast(e.message || 'Couldn’t get them ready to merge.', 6000);
    return;
  }
  render();
  dlg.showModal();
}
