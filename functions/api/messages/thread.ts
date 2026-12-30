import type { AccountRow, Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { loadContact } from '../../../lib/contacts';
import { provider } from '../../../lib/providers';
import { canReadEmail, canSendEmail, sendGmail } from '../../../lib/providers/google';
import { readMail } from '../../../lib/providers/gmail';
import { buildEmail } from '../../../lib/email';
import type { UserRow } from '../../../lib/types';

async function find(env: Env, user: UserRow, contactId: string, accountId: string) {
  const { row, account: home } = await loadContact(env.DB, user, contactId);
  const account = await env.DB
    .prepare(`SELECT * FROM accounts WHERE id = ?1 AND user_id = ?2 AND provider = 'google'`)
    .bind(accountId, user.id)
    .first<AccountRow>();
  if (!account) throw new HttpError(404, 'That account isn’t connected to Ligatures.');
  if (!canReadEmail(account)) throw new HttpError(403, 'Ligatures doesn’t have permission to see this Gmail account. Connect Gmail again.', 'gmail_read_scope');
  const emails = provider(home.provider).toCard(JSON.parse(row.data_json ?? '{}')).emails.map((e) => e.value);
  return { account, emails };
}

const messageId = (v: unknown) => {
  if (typeof v !== 'string' || !/^[\w-]{1,64}$/.test(v)) throw new HttpError(400, 'Which email?');
  return v;
};

// GET /api/messages/thread?contact=ID&account=ID&message=ID → one email in full
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const q = new URL(request.url).searchParams;
  const id = messageId(q.get('message'));
  const { account, emails } = await find(env, user, q.get('contact') ?? '', q.get('account') ?? '');
  const { message } = await readMail({ env, db: env.DB, account }, id, emails);
  return json(message);
};

// POST /api/messages/thread  { contactId, accountId, messageId, to, body }  → reply in the same thread.
// `to` is the address the person saw; if that’s not who the reply would go to, nothing is sent.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const b = await readJson<Record<string, unknown>>(request);
  const id = messageId(b.messageId);
  const text = typeof b.body === 'string' ? b.body.slice(0, 50_000) : '';
  if (!text.trim()) throw new HttpError(400, 'Write a message.');
  const { account, emails } = await find(env, user, String(b.contactId ?? ''), String(b.accountId ?? ''));
  if (!canSendEmail(account)) {
    throw new HttpError(403, 'Ligatures doesn’t have permission to send email from this account yet. Connect Gmail and try again.', 'gmail_scope');
  }
  const ctx = { env, db: env.DB, account };
  const { message, messageIdHeader, references } = await readMail(ctx, id, emails);
  const to = message.replyTo;
  if (!to) throw new HttpError(400, 'This email has no address to reply to.');
  if (String(b.to ?? '').toLowerCase() !== to.email.toLowerCase()) {
    throw new HttpError(409, 'Who this reply goes to has changed. Open the email again and check.', 'conflict');
  }
  const subject = /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`.trim();
  const sent = await sendGmail(ctx, buildEmail({ to: [to], subject, body: text, inReplyTo: messageIdHeader, references }), message.threadId);
  return json({ ok: true, messageId: sent.id });
};
