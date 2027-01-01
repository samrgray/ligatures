// A way back from moving between accounts (lib/move.ts). Everything Ligatures keeps for you is
// copied, row by row, in the same transaction as the move; for 30 days you can put it all back.
// The copy never leaves the database. It includes the old account’s access to Google (encrypted,
// as always), which is only given up when the copy is deleted.

import type { AccountRow, Env, UserRow } from './types';
import { decryptJson, encryptJson } from './crypto';
import { KEEP } from './edits';
import { HttpError, now } from './http';
import { provider } from './providers';

/** Sign-ins, phones, the Mac’s key and caches stay as they are now, whatever is restored. */
const AS_THEY_ARE = ['sessions', 'oauth_states', 'app_codes', 'devices', 'macs', 'mac_codes', 'geocodes', 'restore_points', 'restore_rows', 'move_changes'];
/** What other tables point to: put back first, cleared last. */
const PARENTS = ['accounts', 'contacts', 'field_defs', 'local_lists'];
/** Lists that don’t sync are nowhere else, so ones here now are kept too, whatever is restored. */
const LISTS = ['local_lists', 'list_members'];

type Tables = Record<string, string[]>;
type Point = { id: string; user_id: string; account_json: string; prefs: string | null; tables_json: string; created_at: number };

const live = `deleted_at IS NULL AND merged_into IS NULL`;

/** Every table of someone’s data, and its columns, parents first. New ones are found by themselves. */
async function tablesOf(db: D1Database): Promise<Tables> {
  const rows = (
    await db
      .prepare(`SELECT m.name AS t, c.name AS c FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%' ORDER BY m.name, c.cid`)
      .all<{ t: string; c: string }>()
  ).results;
  const all: Tables = {};
  for (const r of rows) (all[r.t] ??= []).push(r.c);
  const names = Object.keys(all).filter((t) => all[t].includes('user_id') && !AS_THEY_ARE.includes(t));
  return Object.fromEntries([...PARENTS, ...names.filter((t) => !PARENTS.includes(t))].map((t) => [t, all[t]]));
}

const q = (name: string) => `"${name}"`;

/** Copy someone’s rows of one table. ?1 is them, ?2 the copy. */
const copyOut = (table: string, cols: string[], where = '1') =>
  `INSERT INTO restore_rows (point_id, user_id, table_name, row_json) SELECT ?2, ?1, '${table}', json_array(${cols.map(q).join(', ')}) FROM ${q(table)} WHERE user_id = ?1 AND ${where}`;
/** And put them back. */
const copyIn = (table: string, cols: string[], where = '1', then = '') =>
  `INSERT INTO ${q(table)} (${cols.map(q).join(', ')}) SELECT ${cols.map((_, i) => `json_extract(row_json, '$[${i}]')`).join(', ')}
   FROM restore_rows WHERE user_id = ?1 AND point_id = ?2 AND table_name = '${table}' AND ${where} ${then}`;

/** What to add to the move’s transaction, before anything else in it, to be able to go back. */
export async function saveEverything(db: D1Database, user: UserRow, from: AccountRow): Promise<{ id: string; stmts: D1PreparedStatement[] }> {
  const tables = await tablesOf(db);
  const id = crypto.randomUUID();
  // Copies made for this move of people who weren’t archived aren’t part of how things were.
  const only: Record<string, string> = { archives: `contact_id NOT IN (SELECT id FROM contacts WHERE user_id = ?1 AND ${live} AND archived_at IS NULL)` };
  return {
    id,
    stmts: [
      db
        .prepare('INSERT INTO restore_points (id, user_id, account_json, prefs, tables_json, created_at) SELECT ?1, id, ?3, prefs, ?4, ?5 FROM users WHERE id = ?2')
        .bind(id, user.id, JSON.stringify(from), JSON.stringify(tables), now()),
      ...Object.entries(tables).map(([t, cols]) => db.prepare(copyOut(t, cols, only[t])).bind(user.id, id)),
    ],
  };
}

const latest = (db: D1Database, userId: string) =>
  db.prepare('SELECT * FROM restore_points WHERE user_id = ?1 AND created_at > ?2 ORDER BY created_at DESC LIMIT 1').bind(userId, now() - KEEP).first<Point>();

/** For Settings: when the copy is from, and how long it’s kept. */
export async function restorable(db: D1Database, userId: string): Promise<{ at: number; until: number } | null> {
  const r = await db.prepare('SELECT MAX(created_at) AS at FROM restore_points WHERE user_id = ?1 AND created_at > ?2').bind(userId, now() - KEEP).first<{ at: number | null }>();
  return r?.at ? { at: r.at, until: r.at + KEEP } : null;
}

const KINDS: [string, string, string][] = [
  // name, table, which rows
  ['Google contacts', 'contacts', `${live} AND draft = 0 AND archived_at IS NULL`],
  ['Drafts', 'contacts', `${live} AND draft = 1 AND archived_at IS NULL`],
  ['Archived contacts', 'contacts', `${live} AND archived_at IS NOT NULL`],
  ['Filled-in fields', 'field_values', '1'],
  ['Relationships', 'relationships', '1'],
  ['Reminders', 'reminders', '1'],
  ['Name recordings', 'pronunciations', '1'],
  ['Sightings and sent messages', 'interactions', '1'],
  ['Map pins', 'pins', '1'],
];

/** What restoring would replace: how much there is now and in the copy, and what’s newer than it. */
export async function previewRestore(env: Env, user: UserRow) {
  const db = env.DB;
  const point = await latest(db, user.id);
  if (!point) throw gone();
  const tables = JSON.parse(point.tables_json) as Tables;
  const here = await tablesOf(db);
  const counts = await db.batch<{ now: number; saved: number; newer: number }>(
    KINDS.map(([, t, where]) => {
      // The same test on the copy: each column it names, by its place in the row.
      const saved = where.replace(/\b(deleted_at|merged_into|draft|archived_at)\b/g, (c) => `json_extract(row_json, '$[${tables[t].indexOf(c)}]')`);
      const stamp = ['updated_at', 'created_at', 'occurred_at'].find((c) => here[t].includes(c));
      return db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM ${q(t)} WHERE user_id = ?1 AND ${where}) AS now,
             (SELECT COUNT(*) FROM restore_rows WHERE user_id = ?1 AND point_id = ?2 AND table_name = '${t}' AND ${saved}) AS saved,
             (SELECT COUNT(*) FROM ${q(t)} WHERE user_id = ?1 AND ${where} AND ${stamp} > ?3) AS newer`,
        )
        .bind(user.id, point.id, point.created_at);
    }),
  );
  return {
    id: point.id,
    at: point.created_at,
    until: point.created_at + KEEP,
    // Google’s contacts change with every sync, and what’s in Google isn’t lost.
    kinds: KINDS.map(([name], i) => ({ name, now: counts[i].results[0].now, saved: counts[i].results[0].saved, newer: i ? counts[i].results[0].newer : 0 })).filter((k) => k.now || k.saved),
  };
}
const gone = () => new HttpError(404, 'There’s no saved copy to go back to.');

/**
 * Put everything back as it was just before the move, all or nothing. Changes nothing in Google:
 * the next sync brings Google’s contacts up to date.
 */
export async function restoreEverything(env: Env, user: UserRow, id: unknown) {
  const db = env.DB;
  const point = await latest(db, user.id);
  if (!point || point.id !== id) throw gone();
  const saved = JSON.parse(point.tables_json) as Tables;
  const here = await tablesOf(db);
  // Accounts connected since. The old one, connected again, takes its old place, with its new access.
  const extra = (
    await db
      .prepare(`SELECT * FROM accounts WHERE user_id = ?1 AND id NOT IN (SELECT json_extract(row_json, '$[${saved.accounts.indexOf('id')}]') FROM restore_rows WHERE point_id = ?2 AND table_name = 'accounts')`)
      .bind(user.id, id)
      .all<AccountRow>()
  ).results;
  const old = JSON.parse(point.account_json) as AccountRow;
  const again = extra.find((a) => a.provider === old.provider && a.provider_account_id === old.provider_account_id);
  const access = again?.credentials_enc ? await encryptJson(env, old.id, await decryptJson(env, again.id, again.credentials_enc)) : null;

  const t = now();
  const names = Object.keys(saved).filter((x) => here[x]);
  const cols = (x: string) => saved[x].filter((c) => here[x].includes(c));
  if (names.some((x) => cols(x).length !== saved[x].length)) throw new HttpError(409, 'Ligatures has changed too much since this copy was made to restore it here.');
  const run = (sql: string, point_id = point.id) => db.prepare(sql).bind(user.id, point_id);
  const aside = `${point.id}:now`;
  const changes = (await db.prepare(`SELECT name FROM pragma_table_info('move_changes') ORDER BY cid`).all<{ name: string }>()).results.map((c) => c.name);
  const only: Record<string, string> = {
    local_lists: `json_extract(row_json, '$[${here.local_lists.indexOf('account_id')}]') IN (SELECT id FROM accounts WHERE user_id = ?1)`,
    // Only where both are in the same account: the move put some lists’ people in the other one.
    list_members: `EXISTS (SELECT 1 FROM contacts c JOIN local_lists l ON l.account_id = c.account_id WHERE c.user_id = ?1
      AND c.id = json_extract(row_json, '$[${here.list_members.indexOf('contact_id')}]') AND l.id = json_extract(row_json, '$[${here.list_members.indexOf('list_id')}]'))`,
  };
  await db.batch([
    ...LISTS.map((x) => run(copyOut(x, here[x]), aside)),
    // What the move added in Google can still be undone afterwards, so those notes stay.
    run(copyOut('move_changes', changes), aside),
    ...[...names].reverse().filter((x) => x !== 'accounts').map((x) => db.prepare(`DELETE FROM ${q(x)} WHERE user_id = ?1`).bind(user.id)),
    // An account that’s still connected keeps the access it has now.
    ...(again ? [db.prepare('DELETE FROM accounts WHERE id = ?1').bind(again.id)] : []),
    // Any other account connected since stays, and is fetched afresh.
    db.prepare('UPDATE accounts SET sync_token = NULL WHERE user_id = ?1').bind(user.id),
    run(copyIn('accounts', saved.accounts, '1', 'ON CONFLICT(id) DO UPDATE SET sync_token = excluded.sync_token, groups_json = excluded.groups_json')),
    ...(access ? [db.prepare('UPDATE accounts SET credentials_enc = ?2, scopes = ?3 WHERE id = ?1').bind(old.id, access, again!.scopes)] : []),
    ...names.filter((x) => x !== 'accounts').map((x) => run(copyIn(x, saved[x]))),
    ...LISTS.map((x) => run(copyIn(x, here[x], only[x], 'ON CONFLICT DO NOTHING'), aside)),
    run(copyIn('move_changes', changes, `json_extract(row_json, '$[${changes.indexOf('contact_id')}]') IN (SELECT id FROM contacts WHERE user_id = ?1)`), aside),
    // A reminder that came due since has been sent already.
    db.prepare('UPDATE reminders SET sent_at = due_at WHERE user_id = ?1 AND sent_at IS NULL AND due_at <= ?2').bind(user.id, t),
    db.prepare('UPDATE users SET prefs = ?2 WHERE id = ?1').bind(user.id, point.prefs),
    db.prepare('DELETE FROM restore_rows WHERE user_id = ?1').bind(user.id),
    db.prepare('DELETE FROM restore_points WHERE user_id = ?1').bind(user.id),
  ]);
  return { ok: true };
}

/** Delete copies, and give up access to the accounts only they still had. Returns any that didn’t confirm. */
export async function forgetCopies(env: Env, userId: string, which: 'all' | 'expired' | { except: string }): Promise<string[]> {
  const db = env.DB;
  const points = (await db.prepare('SELECT id, account_json, created_at FROM restore_points WHERE user_id = ?1').bind(userId).all<Point>()).results.filter((p) =>
    which === 'all' ? true : which === 'expired' ? p.created_at <= now() - KEEP : p.id !== which.except,
  );
  if (!points.length) return [];
  const ids = JSON.stringify(points.map((p) => p.id));
  await db.batch([
    db.prepare('DELETE FROM restore_rows WHERE point_id IN (SELECT value FROM json_each(?1))').bind(ids),
    db.prepare('DELETE FROM restore_points WHERE id IN (SELECT value FROM json_each(?1))').bind(ids),
  ]);
  return giveUpAccess(env, points.map((p) => JSON.parse(p.account_json) as AccountRow));
}

/** Disconnect accounts that aren’t connected any more: giving up access ends it for the whole Google account. */
export async function giveUpAccess(env: Env, accounts: AccountRow[]): Promise<string[]> {
  const left = new Set<string>();
  for (const a of accounts) {
    const again = await env.DB.prepare('SELECT 1 FROM accounts WHERE provider = ?1 AND provider_account_id = ?2').bind(a.provider, a.provider_account_id).first();
    if (again) continue;
    const p = provider(a.provider);
    if (!(await p.disconnect(env, a).catch(() => false))) left.add(p.name);
  }
  return [...left];
}

export const copiedAccounts = async (db: D1Database, userId: string): Promise<AccountRow[]> =>
  (await db.prepare('SELECT account_json FROM restore_points WHERE user_id = ?1').bind(userId).all<{ account_json: string }>()).results.map((r) => JSON.parse(r.account_json));
