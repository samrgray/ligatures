import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { accountsFor } from '../../../lib/contacts';
import { everyone } from '../../../lib/mac';
import { canReadEmail } from '../../../lib/providers/google';
import { readCursor, writeCursor } from '../../../lib/email';
import { recentMail, same } from '../../../lib/providers/gmail';

const PER_CALL = 40; // each email is its own request to Gmail, and Cloudflare’s free plan allows 50

// GET /api/messages/inbox[?page=…][&q=words] → { connected, messages: [newest first], next, from, errors }
// Recent email with anyone in Ligatures, live from Gmail. A page may find nobody and still have more
// after it; `from` is how far back it’s complete. With `q`, all email with those words. Nothing is stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const params = new URL(request.url).searchParams;
  const cursor = readCursor(params.get('page'));
  const words = (params.get('q') ?? '').trim().slice(0, 200);
  const readable = (await accountsFor(env.DB, user.id)).filter((a) => a.provider === 'google' && canReadEmail(a));
  const accounts = cursor ? readable.filter((a) => cursor[a.id]) : readable;
  if (!accounts.length) return json({ connected: readable.length > 0, messages: [], next: null, from: 0, errors: [] });

  const who = new Map<string, string[]>();
  for (const c of await everyone(env, user.id)) for (const e of c.emails) who.set(same(e), [...(who.get(same(e)) ?? []), c.id]);
  const limit = Math.max(1, Math.floor(PER_CALL / accounts.length));
  const results = await Promise.allSettled(accounts.map((account) => recentMail({ env, db: env.DB, account }, who, limit, cursor?.[account.id], words)));

  const messages = [];
  const next: Record<string, string> = {};
  const failed: unknown[] = [];
  let from = 0;
  for (const [i, r] of results.entries()) {
    if (r.status === 'rejected') {
      failed.push(r.reason);
      continue;
    }
    messages.push(...r.value.messages);
    if (r.value.next) {
      next[accounts[i].id] = r.value.next;
      if (Number.isFinite(r.value.from)) from = Math.max(from, r.value.from);
    }
  }
  // One account failing shouldn’t hide the others’ email.
  if (failed.length === results.length) throw failed[0];
  return json({
    connected: true,
    messages: messages.sort((a, b) => b.at - a.at),
    next: writeCursor(next),
    from,
    errors: failed.map((e) => (e instanceof HttpError ? e.message : 'One account’s email couldn’t be loaded.')),
  });
};
