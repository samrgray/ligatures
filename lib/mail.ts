// What the email routes share: whose Gmail to look in, and which addresses are the contact’s.

import type { AccountRow, Env, UserRow } from './types';
import { HttpError } from './http';
import { loadContact } from './contacts';
import { provider } from './providers';
import { canReadEmail } from './providers/google';

export async function mailWith(env: Env, user: UserRow, contactId: string, accountId: string) {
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

export const messageId = (v: unknown) => {
  if (typeof v !== 'string' || !/^[\w-]{1,64}$/.test(v)) throw new HttpError(400, 'Which email?');
  return v;
};
