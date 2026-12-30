// Settings › Devices: where you’re signed in, and signing those devices out.
let app;
let list = null;
let error = '';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Last used is only noted once an hour, so nothing finer than that is claimed. */
function used(d) {
  if (d.current) return 'This device';
  const hours = Math.floor((Date.now() - d.lastUsedAt) / 3600_000);
  if (hours < 1) return 'Used in the last hour';
  if (hours < 24) return `Last used ${hours} hr ago`;
  return `Last used ${app.shortDate(d.lastUsedAt)}`;
}

function inner() {
  if (!list) return error ? `<p class="log-error" role="alert">${esc(error)}</p>` : '<p>Loading…</p>';
  return `<div class="set-group">${list
    .map(
      (d) => `<div class="set-row"><div class="set-text"><div class="set-label">${esc(d.device)}</div><div class="set-note">${esc(used(d))} · Signed in ${esc(app.shortDate(d.signedInAt))}</div></div>${
        d.current ? '' : `<button type="button" class="btn" data-device="${esc(d.id)}" aria-label="Sign out ${esc(d.device)}">Sign Out</button>`
      }</div>`,
    )
    .join('')}</div>
    <div class="set-actions"><button type="button" class="btn danger" data-device="all">Sign Out Everywhere…</button></div>`;
}

export const devicesSettings = () => `<h3>Devices</h3>
  <p>Where you’re signed in to Ligatures. If you don’t recognize one, sign it out.</p>
  <div id="devices-list">${inner()}</div>`;

function draw() {
  const el = document.getElementById('devices-list');
  if (el) el.innerHTML = inner();
}

/** Called when Settings shows Devices. */
export async function loadDevices() {
  error = '';
  try {
    list = (await app.api('/sessions')).sessions;
  } catch (e) {
    if (e.code === 'signed_out') return app.handleError(e);
    list = null;
    error = e.message;
  }
  draw();
}

async function signOut(id) {
  const all = id === 'all';
  const d = list?.find((x) => x.id === id);
  if (!all && !d) return;
  const ok = await app.confirm(
    all
      ? { title: 'Sign out everywhere?', body: 'Every browser and iPhone will need to sign in with Google again, including this one. Your contacts and everything else stay as they are.', action: 'Sign Out Everywhere' }
      : { title: `Sign out ${d.device}?`, body: 'It will need to sign in with Google again. Reminders stop showing there.', action: 'Sign Out' },
  );
  if (!ok) return;
  try {
    await app.api('/sessions/end', { method: 'POST', body: all ? { all: true } : { id } });
    if (all) return void (location.href = '/');
    app.toast(`Signed out ${d.device}.`);
    await loadDevices();
  } catch (e) {
    app.handleError(e);
  }
}

export function initDevices(deps) {
  app = deps;
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-device]');
    if (b) signOut(b.dataset.device);
  });
}
