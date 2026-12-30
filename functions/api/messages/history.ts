import type { AccountRow, Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { accountsFor, loadContact } from '../../../lib/contacts';
import { provider } from '../../../lib/providers';
import { canReadEmail } from '../../../lib/providers/google';
import { listMail, type MailSummary } from '../../../lib/providers/gmail';

// Each email in the list is its own request to Gmail, and Cloudflare’s free plan allows 50 per call.
const PER_CALL = 40;
const PER_ACCOUNT = 15;

/** Where each account’s next page starts. */
function readCursor(s: string | null): Record<string, string> | null {
  if (!s) return null;
  try {
    const v = JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
    if (v && typeof v === 'object' && Object.values(v).every((x) => typeof x === 'string')) return v;
  } catch {
    /* falls through */
  }
  throw new HttpError(400, 'Bad page.');
}

// GET /api/messages/history?contact=ID[&page=…]
//   → { connected, messages: [newest first], next, errors: [message] }
// Recent email with a contact, live from Gmail. Nothing is stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const url = new URL(request.url);
  const { row, account: home } = await loadContact(env.DB, user, url.searchParams.get('contact') ?? '');
  const emails = [...new Set(provider(home.provider).toCard(JSON.parse(row.data_json ?? '{}')).emails.map((e) => e.value.trim()).filter(Boolean))];
  const cursor = readCursor(url.searchParams.get('page'));

  const readable = (await accountsFor(env.DB, user.id)).filter((a) => a.provider === 'google' && canReadEmail(a));
  const accounts: AccountRow[] = cursor ? readable.filter((a) => cursor[a.id]) : readable;
  if (!emails.length || !accounts.length) return json({ connected: readable.length > 0, messages: [], next: null, errors: [] });

  const limit = Math.max(1, Math.min(PER_ACCOUNT, Math.floor(PER_CALL / accounts.length)));
  const results = await Promise.allSettled(accounts.map((account) => listMail({ env, db: env.DB, account }, emails, limit, cursor?.[account.id])));

  const messages: MailSummary[] = [];
  const next: Record<string, string> = {};
  const failed: unknown[] = [];
  results.forEach((r, i) => {
    if (r.status === 'rejected') return failed.push(r.reason);
    messages.push(...r.value.messages);
    if (r.value.next) next[accounts[i].id] = r.value.next;
  });
  // One account failing shouldn’t hide the others’ email.
  if (failed.length === results.length) throw failed[0];
  return json({
    connected: true,
    messages: messages.sort((a, b) => b.at - a.at),
    next: Object.keys(next).length ? btoa(JSON.stringify(next)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null,
    errors: failed.map((e) => (e instanceof HttpError ? e.message : 'One account’s email couldn’t be loaded.')),
  });
};
