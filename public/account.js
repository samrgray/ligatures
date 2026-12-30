// Deleting your account: Settings › Data › Delete Account…
import { demoOn } from './demo.js';

const NOTICE = 'ligature-deleted';

/** Asks first (you type “delete”), then deletes everything and goes back to the sign-in page. */
export function openDeleteAccount(api) {
  if (demoOn()) return;
  let dlg = document.getElementById('delete-account-dlg');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'delete-account-dlg';
    dlg.className = 'confirm-dlg';
    dlg.setAttribute('aria-labelledby', 'delete-account-title');
    document.body.append(dlg);
  }
  dlg.innerHTML = `<form class="dlg">
      <h2 id="delete-account-title">Delete your Ligatures account?</h2>
      <p>This deletes everything Ligatures keeps for you: your fields, notes, relationships, reminders, pins and recordings. Drafts and archived contacts exist only in Ligatures, so they’ll be gone too. It can’t be undone.</p>
      <p>Your contacts in Google stay as they are, and Ligatures loses access to them.</p>
      <p>To keep a copy, <a class="link" href="/api/backup" download>download a backup</a> first.</p>
      <label class="delete-confirm"><span>Type <b>delete</b> to confirm</span>
        <input class="input" id="delete-account-word" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus></label>
      <p class="log-error" role="alert" hidden></p>
      <div class="dlg-foot">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button class="btn destructive" disabled>Delete Account</button>
      </div>
    </form>`;
  const form = dlg.querySelector('form');
  const word = dlg.querySelector('input');
  const go = dlg.querySelector('.destructive');
  const cancel = dlg.querySelector('[data-cancel]');
  const error = dlg.querySelector('[role="alert"]');
  const typed = () => word.value.trim().toLowerCase() === 'delete';
  let busy = false;
  word.addEventListener('input', () => (go.disabled = !typed()));
  cancel.addEventListener('click', () => dlg.close());
  dlg.oncancel = (e) => busy && e.preventDefault();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !typed()) return;
    busy = go.disabled = cancel.disabled = word.disabled = true;
    go.textContent = 'Deleting…';
    error.hidden = true;
    try {
      const { stillConnected = [] } = await api('/account/delete', { method: 'POST', body: { confirm: 'delete' } });
      forget();
      sessionStorage.setItem(NOTICE, stillConnected.join(', ') || '-');
      location.replace('/');
    } catch (err) {
      busy = cancel.disabled = word.disabled = false;
      go.disabled = !typed();
      go.textContent = 'Delete Account';
      error.textContent = err.message;
      error.hidden = false;
    }
  });
  dlg.showModal();
}

/** What this browser remembers about you: list names, a half-written email and so on. */
function forget() {
  for (const store of [localStorage, sessionStorage]) {
    for (const k of Object.keys(store)) if (k.startsWith('ligature')) store.removeItem(k);
  }
}

/** For the sign-in page, once, right after deleting. */
export function deletedNotice() {
  try {
    const v = sessionStorage.getItem(NOTICE);
    sessionStorage.removeItem(NOTICE);
    if (!v) return '';
    return v === '-'
      ? 'Your account was deleted.'
      : `Your account was deleted, but ${v} didn’t confirm that Ligatures was disconnected. You can remove it in your ${v} account’s settings.`;
  } catch {
    return '';
  }
}
