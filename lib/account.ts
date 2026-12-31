import type { Env, UserRow } from './types';
import { accountsFor } from './contacts';
import { provider } from './providers';
import { metaKeysFor } from './limits';
import { relay } from './mac';
import { copiedAccounts, giveUpAccess } from './restore';

/** What others point to, so it goes last (and the database doesn’t have to chase each reference). */
const PARENTS = ['field_defs', 'contacts', 'accounts'];

/**
 * Deletes a person and everything Ligatures keeps for them. Like the backup, it finds the tables
 * itself: any with a user_id column, so data from new features goes too. Contacts in Google are
 * never touched. Returns the names of any accounts that couldn’t be disconnected.
 */
export async function deleteAccount(env: Env, user: UserRow): Promise<string[]> {
  const db = env.DB;
  const accounts = await accountsFor(db, user.id); // their credentials, for disconnecting afterwards

  const copied = await copiedAccounts(db, user.id);

  const tables = (
    await db
      .prepare(
        `SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'
           AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) c WHERE c.name = 'user_id') ORDER BY m.name`,
      )
      .all<{ name: string }>()
  ).results.map((t) => t.name);
  const order = [...tables.filter((t) => !PARENTS.includes(t)), ...PARENTS.filter((t) => tables.includes(t))];

  // One batch: either all of it goes or none does.
  await db.batch([
    ...order.map((t) => db.prepare(`DELETE FROM "${t}" WHERE user_id = ?1`).bind(user.id)),
    ...metaKeysFor(user.id).map((key) => db.prepare('DELETE FROM meta WHERE key = ?1').bind(key)),
    db.prepare('DELETE FROM users WHERE id = ?1').bind(user.id),
  ]);

  // Everything is gone by now, so nothing below may fail the request.
  if (env.RELAY) {
    await relay(env, user.id)
      .fetch('https://relay/disconnect', { method: 'POST' })
      .catch((e) => console.warn('relay not disconnected', e));
  }
  const left: string[] = [];
  await Promise.all(
    accounts.map(async (a) => {
      const p = provider(a.provider);
      if (!(await p.disconnect(env, a).catch(() => false)) && !left.includes(p.name)) left.push(p.name);
    }),
  );
  for (const name of await giveUpAccess(env, copied).catch(() => [])) if (!left.includes(name)) left.push(name);
  return left;
}
