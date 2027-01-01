// Compare Lists: pick two or more lists and see who’s on each. Tick a cell to add or take off one
// person, or use the buttons under a list’s name for everyone shown (or just the people you’ve ticked).
// Changes go through the same /lists call as everywhere else, and each can be undone while this is open.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const CHUNK = 500; // the server takes up to 1000 people at a time
const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

let ctx = null; // the app’s helpers (see openCompare), plus what’s chosen here

const has = (c, id) => c.groups.includes(id);
const lists = () => (ctx.accountId ? ctx.lists(ctx.accountId).map(({ g }) => g) : []);
/** The lists being compared, in the order they were picked. */
const picked = () => ctx.picked.map((id) => lists().find((g) => g.id === id)).filter(Boolean);

/** Everyone on any of the lists, plus anyone taken off all of them since this opened. */
function union(cols) {
  return ctx.sort(ctx.contacts().filter((c) => c.accountId === ctx.accountId && (ctx.kept.has(c.id) || cols.some((g) => has(c, g.id)))));
}

function matches(c, cols, show = ctx.show) {
  if (show === 'all') return true;
  if (show === 'every') return cols.every((g) => has(c, g.id));
  if (show === 'some') return !cols.every((g) => has(c, g.id));
  // list:<id>. With two lists, the people only on that one; with more, everyone on it.
  const id = show.slice(5);
  return has(c, id) && (cols.length > 2 || cols.every((g) => g.id === id || !has(c, g.id)));
}

function shownPeople(cols) {
  const words = ctx.query.toLowerCase().split(/\s+/).filter(Boolean);
  return union(cols).filter((c) => matches(c, cols) && words.every((w) => `${c.displayName} ${c.organization || ''}`.toLowerCase().includes(w)));
}

/** Who the buttons under a list’s name act on: the people ticked, or everyone shown. */
function targets(cols) {
  const shown = shownPeople(cols);
  const ticked = shown.filter((c) => ctx.ticked.has(c.id));
  return ticked.length ? ticked : shown;
}

function pickerHtml() {
  const accounts = ctx.accounts();
  return accounts
    .filter((a) => !ctx.picked.length || a.id === ctx.accountId)
    .map(
      (a) => `${accounts.length > 1 ? `<div class="cmp-h">${esc(a.label || a.providerName)}</div>` : ''}
        <div class="cmp-pick">${ctx
          .lists(a.id)
          .map(({ g, depth }) => {
            const on = ctx.accountId === a.id && ctx.picked.includes(g.id);
            return `<label class="check-row" data-depth="${Math.min(depth, 8)}"><input type="checkbox" data-cmp-pick="${esc(g.id)}" data-account="${esc(a.id)}"${on ? ' checked' : ''}> ${ctx.badge(a.id, g)}</label>`;
          })
          .join('') || '<p>No lists yet.</p>'}</div>`,
    )
    .join('');
}

function tableHtml(cols) {
  const shown = shownPeople(cols);
  const ticked = shown.filter((c) => ctx.ticked.has(c.id)).length;
  const who = ticked ? shown.filter((c) => ctx.ticked.has(c.id)) : shown;
  const off = ctx.busy ? ' disabled' : '';
  const head = cols
    .map((g) => {
      const on = who.filter((c) => has(c, g.id)).length;
      const add = who.length - on;
      return `<th scope="col"><div class="cmp-col">${ctx.badge(ctx.accountId, g)}
          <span class="cmp-acts">
            <button type="button" class="btn" data-cmp-key="add:${esc(g.id)}" data-cmp-add="${esc(g.id)}"${add ? off : ' disabled'} aria-label="Add ${people(add)} to ${esc(g.name)}">Add ${add}</button>
            <button type="button" class="btn" data-cmp-key="rm:${esc(g.id)}" data-cmp-remove="${esc(g.id)}"${on ? off : ' disabled'} aria-label="Remove ${people(on)} from ${esc(g.name)}">Remove ${on}</button>
          </span></div></th>`;
    })
    .join('');
  const rows = shown
    .map((c) => {
      const name = c.displayName || 'No name';
      return `<tr><th scope="row"><label class="cmp-who"><input type="checkbox" data-cmp-key="t:${esc(c.id)}" data-cmp-tick="${esc(c.id)}"${ctx.ticked.has(c.id) ? ' checked' : ''}>
          <span class="cmp-name">${esc(name)}${c.organization ? `<small>${esc(c.organization)}</small>` : ''}</span></label></th>${cols
            .map((g) => {
              const on = has(c, g.id);
              return `<td><button type="button" class="cmp-cell" role="checkbox" aria-checked="${on}" data-cmp-key="c:${esc(c.id)}:${esc(g.id)}" data-cmp-cell="${esc(g.id)}" data-id="${esc(c.id)}"${off}
                aria-label="${esc(name)} on ${esc(g.name)}" title="${on ? 'Remove from' : 'Add to'} ${esc(g.name)}">${on ? ctx.icons.check : ''}</button></td>`;
            })
            .join('')}</tr>`;
    })
    .join('');
  return `<p class="cmp-hint">${
    ticked ? `Add and Remove apply to the ${ticked === 1 ? 'person' : people(ticked)} you ticked.` : `Add and Remove apply to everyone shown (${shown.length}). Tick names to choose specific people.`
  }</p>
    <div class="cmp-scroll" data-cmp-scroll><table class="cmp-table">
      <thead><tr><th scope="col"><label class="cmp-who"><input type="checkbox" data-cmp-key="all" data-cmp-all${ticked && ticked === shown.length ? ' checked' : ''}${shown.length ? '' : ' disabled'} aria-label="Tick everyone shown"> <span>Name</span></label></th>${head}</tr></thead>
      <tbody>${rows}</tbody></table>${shown.length ? '' : '<p class="cmp-empty">Nobody here.</p>'}</div>`;
}

function render() {
  const dlg = document.getElementById('compare-dlg');
  const cols = picked();
  const choosing = ctx.choosing || cols.length < 2;
  // Forget ticks on people who are no longer shown, so the buttons never act on someone out of sight.
  if (!choosing) {
    const shown = new Set(shownPeople(cols).map((c) => c.id));
    for (const id of ctx.ticked) if (!shown.has(id)) ctx.ticked.delete(id);
  }
  // Drawn again from scratch: keep the place, and where the keyboard was.
  const scroll = dlg.querySelector('[data-cmp-scroll]');
  const at = scroll && [scroll.scrollTop, scroll.scrollLeft];
  const focused = dlg.contains(document.activeElement) ? document.activeElement : null;
  const key = focused?.dataset.cmpKey;
  const caret = key === 'q' ? focused.selectionStart : null;

  const everyone = choosing ? [] : union(cols);
  const views = [
    ['all', 'Everyone'],
    ['every', cols.length === 2 ? 'On both' : `On all ${cols.length}`],
    ...(cols.length > 2 ? [['some', 'Not on all']] : []),
    ...cols.map((g) => [`list:${g.id}`, `${cols.length > 2 ? 'On' : 'Only'} ${g.name}`]),
  ];
  const last = ctx.done[ctx.done.length - 1];
  dlg.innerHTML = `<div class="dlg cmp">
      <div class="cmp-top"><h2 id="compare-title">Compare Lists</h2>${
        choosing ? '' : '<button type="button" class="btn" data-cmp-key="choose" data-cmp-choose>Choose Lists…</button>'
      }</div>
      ${
        choosing
          ? `<p>Choose two or more lists.</p>${pickerHtml()}`
          : `<div class="cmp-tools"><div class="seg" role="group" aria-label="Show">${views
              .map(
                ([v, label]) => `<button type="button" data-cmp-key="v:${esc(v)}" data-cmp-show="${esc(v)}" aria-pressed="${ctx.show === v}">${esc(label)} <span class="count">${everyone.filter((c) => matches(c, cols, v)).length}</span></button>`,
              )
              .join('')}</div>
            <input class="input" type="search" data-cmp-key="q" data-cmp-q placeholder="Search" aria-label="Search these people" autocomplete="off" value="${esc(ctx.query)}"></div>
            ${tableHtml(cols)}`
      }
      <div class="dlg-foot"><span class="cmp-status" role="status">${ctx.busy ? 'Saving…' : last ? `${esc(last.text)} <button type="button" class="link" data-cmp-key="undo" data-cmp-undo>Undo</button>` : esc(ctx.note)}</span>
        ${choosing ? `<button type="button" class="btn primary" data-cmp-key="go" data-cmp-go${cols.length < 2 ? ' disabled' : ''}>Compare</button>` : ''}
        <button type="button" class="btn" data-cmp-key="close" data-cmp-close>${choosing ? 'Cancel' : 'Done'}</button></div>
    </div>`;
  const next = dlg.querySelector('[data-cmp-scroll]');
  if (next && at) [next.scrollTop, next.scrollLeft] = at;
  const all = dlg.querySelector('[data-cmp-all]');
  if (all) all.indeterminate = ctx.ticked.size > 0 && !all.checked;
  if (focused) {
    const again = key && [...dlg.querySelectorAll('[data-cmp-key]')].find((e) => e.dataset.cmpKey === key && !e.disabled);
    (again || dlg).focus({ preventScroll: true });
    if (again && caret !== null) again.setSelectionRange(caret, caret);
  }
}

/** Adds or takes off these people. Returns the ones done: all of them, unless part of a big change failed. */
async function send(groupId, ids, add) {
  const done = [];
  ctx.busy = true;
  render();
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      const r = await ctx.api('/lists', { method: 'POST', body: { action: 'members', accountId: ctx.accountId, groupId, [add ? 'add' : 'remove']: part } });
      ctx.apply(ctx.accountId, r);
      done.push(...part);
    }
  } catch (e) {
    ctx.error(e);
  } finally {
    ctx.busy = false;
  }
  return done;
}

async function change(groupId, ids, add) {
  const g = picked().find((x) => x.id === groupId);
  if (!g || !ids.length || ctx.busy) return;
  const names = new Map(ctx.contacts().map((c) => [c.id, c.displayName || 'No name']));
  for (const id of ids) ctx.kept.add(id);
  const done = await send(groupId, ids, add);
  if (done.length) {
    const who = done.length === 1 ? names.get(done[0]) : people(done.length);
    ctx.done.push({ groupId, ids: done, add, text: add ? `Added ${who} to ${g.name}.` : `Removed ${who} from ${g.name}.` });
  }
  render();
}

async function undo() {
  const last = ctx.done[ctx.done.length - 1];
  if (!last || ctx.busy) return;
  const back = new Set(await send(last.groupId, last.ids, !last.add));
  last.ids = last.ids.filter((id) => !back.has(id));
  if (!last.ids.length) ctx.done.pop();
  ctx.note = back.size ? 'Undone.' : '';
  render();
}

async function onClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if ('cmpClose' in d) return e.currentTarget.close();
  if (ctx.busy) return;
  const cols = picked();
  if ('cmpChoose' in d) ctx.choosing = true;
  else if ('cmpGo' in d) {
    ctx.choosing = false;
    ctx.show = 'all';
    ctx.ticked.clear();
  } else if (d.cmpShow) ctx.show = d.cmpShow;
  else if ('cmpUndo' in d) return undo();
  else if (d.cmpCell) {
    const c = ctx.contacts().find((x) => x.id === d.id);
    return c && change(d.cmpCell, [c.id], !has(c, d.cmpCell));
  } else if (d.cmpAdd) {
    return change(d.cmpAdd, targets(cols).filter((c) => !has(c, d.cmpAdd)).map((c) => c.id), true);
  } else if (d.cmpRemove) {
    const ids = targets(cols).filter((c) => has(c, d.cmpRemove)).map((c) => c.id);
    const g = cols.find((x) => x.id === d.cmpRemove);
    if (ids.length > 1) {
      const ok = await ctx.confirm({ title: `Remove ${people(ids.length)} from “${g.name}”?`, body: 'They stay in your contacts and on their other lists.', action: 'Remove' });
      if (!ok) return;
    }
    return change(g.id, ids, false);
  } else return;
  render();
}

function onChange(e) {
  const t = e.target;
  const d = t.dataset;
  if (d.cmpPick) {
    if (!ctx.picked.length) ctx.accountId = d.account;
    ctx.picked = t.checked ? [...ctx.picked, d.cmpPick] : ctx.picked.filter((id) => id !== d.cmpPick);
    ctx.kept.clear();
    ctx.choosing = true;
    t.dataset.cmpKey = `p:${d.cmpPick}`;
    const top = e.currentTarget.scrollTop;
    render();
    e.currentTarget.scrollTop = top;
    e.currentTarget.querySelector(`[data-cmp-pick="${CSS.escape(d.cmpPick)}"]`)?.focus({ preventScroll: true });
  } else if (d.cmpTick) {
    if (t.checked) ctx.ticked.add(d.cmpTick);
    else ctx.ticked.delete(d.cmpTick);
    render();
  } else if ('cmpAll' in d) {
    ctx.ticked = new Set(t.checked ? shownPeople(picked()).map((c) => c.id) : []);
    render();
  }
}

/**
 * start: { accountId, id } of a list to begin with, if any. app: api, accounts(), lists(accountId) as
 * [{ g, depth }], contacts(), sort(list), badge(accountId, g), apply(accountId, result), confirm(), error(), icons.
 */
export function openCompare(start, app) {
  ctx = { ...app, accountId: start?.accountId ?? null, picked: start ? [start.id] : [], choosing: true, show: 'all', query: '', ticked: new Set(), kept: new Set(), done: [], note: '', busy: false };
  let dlg = document.getElementById('compare-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'compare-dlg';
    dlg.className = 'compare-dlg';
    dlg.tabIndex = -1;
    dlg.setAttribute('aria-labelledby', 'compare-title');
    document.body.append(dlg);
    dlg.addEventListener('click', onClick);
    dlg.addEventListener('change', onChange);
    dlg.addEventListener('input', (e) => {
      if (!('cmpQ' in e.target.dataset)) return;
      ctx.query = e.target.value;
      render();
    });
  }
  render();
  dlg.showModal();
}
