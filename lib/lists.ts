// Lists that don’t sync to Google. A list normally is a Google label, and who’s on it is part of
// each contact there. One with syncing off lives only here: its name in local_lists and its people
// in list_members, so no sync can undo it. Everything else that refers to lists (your fields,
// colors, nesting, order) uses its ID, which starts with “local/” and never goes to a provider.

import type { AccountRow, ContactRow, Env, Group, UserRow } from './types';
import { provider } from './providers';
import { HttpError, now } from './http';
import { refreshContacts, setDraftMembership } from './contacts';

export const isLocal = (listId: string) => listId.startsWith('local/');

interface LocalList {
  id: string;
  account_id: string;
  name: string;
  /** The label it was in Google, if that’s still there. Sync leaves that label out. */
  google_id: string | null;
}

export function sortLists(groups: Group[]): Group[] {
  const starred = (g: Group) => (g.id === 'contactGroups/starred' ? 0 : 1);
  return [...groups].sort((a, b) => starred(a) - starred(b) || a.name.localeCompare(b.name));
}

/** The account’s lists: the provider’s own, without labels left behind there, plus the ones only here. */
export async function withLocalLists(db: D1Database, accountId: string, groups: Group[]): Promise<Group[]> {
  const local = (await db.prepare('SELECT * FROM local_lists WHERE account_id = ?1').bind(accountId).all<LocalList>()).results;
  const left = new Set(local.map((l) => l.google_id));
  return sortLists([
    ...groups.filter((g) => !isLocal(g.id) && !left.has(g.id)),
    ...local.map((l) => ({ id: l.id, name: l.name, system: false, local: true, ...(l.google_id ? { label: true } : {}) })),
  ]);
}

export const saveLists = (db: D1Database, accountId: string, groups: Group[]) =>
  db.prepare('UPDATE accounts SET groups_json = ?2 WHERE id = ?1').bind(accountId, JSON.stringify(groups));

/** The lists only here that these contacts are on. */
export async function localListsOf(db: D1Database, contactIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!contactIds.length) return out;
  const rows = (
    await db
      .prepare('SELECT contact_id, list_id FROM list_members WHERE contact_id IN (SELECT value FROM json_each(?1))')
      .bind(JSON.stringify(contactIds))
      .all<{ contact_id: string; list_id: string }>()
  ).results;
  for (const r of rows) out.set(r.contact_id, [...(out.get(r.contact_id) ?? []), r.list_id]);
  return out;
}

/** Put people on a list that’s only here. */
export const addLocal = (db: D1Database, userId: string, listId: string, contactIds: string[]) =>
  db
    .prepare('INSERT OR IGNORE INTO list_members (list_id, contact_id, user_id, added_at) SELECT ?1, value, ?2, ?4 FROM json_each(?3)')
    .bind(listId, userId, JSON.stringify(contactIds), now());

export const removeLocal = (db: D1Database, listId: string, contactIds: string[]) =>
  db.prepare('DELETE FROM list_members WHERE list_id = ?1 AND contact_id IN (SELECT value FROM json_each(?2))').bind(listId, JSON.stringify(contactIds));

export async function createLocal(db: D1Database, user: UserRow, account: AccountRow, groups: Group[], name: string): Promise<Group> {
  if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'There’s already a list with that name.');
  const id = `local/${crypto.randomUUID()}`;
  await db
    .prepare('INSERT INTO local_lists (id, user_id, account_id, name, google_id, created_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5)')
    .bind(id, user.id, account.id, name, now())
    .run();
  return { id, name, system: false, local: true };
}

export async function renameLocal(db: D1Database, groups: Group[], g: Group, name: string): Promise<Group> {
  if (groups.some((x) => x.id !== g.id && x.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'There’s already a list with that name.');
  await db.prepare('UPDATE local_lists SET name = ?2 WHERE id = ?1').bind(g.id, name).run();
  return { ...g, name };
}

/** Swap IDs in settings, all at once, so a new one is never taken for an old one. */
export function swapIds(text: string, swap: Map<string, string>): string {
  const any = [...swap.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(`(?:${any.join('|')})(?![\\w-])`, 'g'), (s) => swap.get(s)!);
}

/** A list’s ID changes: its fields, color, nesting, order and place in your views follow. */
async function renumber(db: D1Database, userId: string, accountId: string, was: string, is: Group): Promise<D1PreparedStatement[]> {
  const stmts = [
    db
      .prepare('UPDATE field_defs SET list_id = ?4, list_name = ?5 WHERE user_id = ?1 AND account_id = ?2 AND list_id = ?3')
      .bind(userId, accountId, was, is.id, is.name),
  ];
  const row = await db.prepare('SELECT prefs FROM users WHERE id = ?1').bind(userId).first<{ prefs: string | null }>();
  if (row?.prefs) stmts.push(db.prepare('UPDATE users SET prefs = ?2 WHERE id = ?1').bind(userId, swapIds(row.prefs, new Map([[was, is.id]]))));
  return stmts;
}

/** People whose kept copy (archived, or folded in by a merge) says they were on a list. */
const copiesOn = `SELECT a.contact_id FROM archives a JOIN contacts c ON c.id = a.contact_id WHERE c.account_id = ?1 AND instr(a.groups_json, ?2) > 0`;

const draftsOn = async (db: D1Database, accountId: string, listId: string) =>
  (await db.prepare('SELECT * FROM contacts WHERE account_id = ?1 AND draft = 1 AND instr(data_json, ?2) > 0').bind(accountId, JSON.stringify(listId)).all<ContactRow>()).results;

/**
 * Stop syncing a list. Everyone on it is saved here first; only then, if asked to, is the label
 * deleted in Google (never its contacts). `account` must have just been synced. Returns the list
 * as it is now, and whether its label is still in Google.
 */
export async function stopSyncing(env: Env, user: UserRow, account: AccountRow, groups: Group[], g: Group, deleteLabel: boolean): Promise<{ group: Group; groups: Group[] }> {
  const db = env.DB;
  const p = provider(account.provider);
  const ctx = { env, db, account };
  const { ids, complete } = await p.groupMembers(ctx, g.id);
  const rows = (
    await db
      .prepare(
        // If Google didn’t name everyone, whoever was on the list as of the sync counts too.
        `SELECT * FROM contacts WHERE account_id = ?1 AND draft = 0 AND deleted_at IS NULL AND merged_into IS NULL AND archived_at IS NULL
           AND (provider_contact_id IN (SELECT value FROM json_each(?2)) OR (?3 = 0 AND instr(data_json, ?4) > 0))`,
      )
      .bind(account.id, JSON.stringify(ids), complete ? 1 : 0, JSON.stringify(g.id))
      .all<ContactRow>()
  ).results;
  // Someone added in Google a moment ago may not have reached us. Don’t lose track of them.
  const here = new Set(rows.map((r) => r.provider_contact_id));
  const unknown = ids.filter((id) => !here.has(id));
  if (unknown.length && (await p.getMany(ctx, unknown)).length) {
    throw new HttpError(409, 'Google has people on this list who aren’t in Ligatures yet. Wait a few minutes, sync, and try again.', 'conflict');
  }
  const drafts = await draftsOn(db, account.id, g.id);
  const copies = (await db.prepare(copiesOn).bind(account.id, JSON.stringify(g.id)).all<{ contact_id: string }>()).results.map((r) => r.contact_id);

  const group: Group = { id: `local/${crypto.randomUUID()}`, name: g.name, system: false, local: true };
  const next = groups.map((x) => (x.id === g.id ? { ...group, label: true } : x));
  await db.batch([
    db
      .prepare('INSERT INTO local_lists (id, user_id, account_id, name, google_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(group.id, user.id, account.id, g.name, g.id, now()),
    addLocal(db, user.id, group.id, [...rows, ...drafts].map((r) => r.id).concat(copies)),
    ...(await renumber(db, user.id, account.id, g.id, group)),
    saveLists(db, account.id, next),
  ]);
  await setDraftMembership(db, drafts, g.id, false, account.provider);

  if (!deleteLabel) return { group: { ...group, label: true }, groups: next };
  try {
    await p.deleteGroup(ctx, g.id);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404) {
      // Syncing is off either way; the label is still there, and says so.
      console.warn('label not deleted', e);
      return { group: { ...group, label: true }, groups: next };
    }
  }
  const done = next.map((x) => (x.id === group.id ? group : x));
  await db.batch([db.prepare('UPDATE local_lists SET google_id = NULL WHERE id = ?1').bind(group.id), saveLists(db, account.id, done)]);
  await refreshContacts(env, account, rows).catch((e) => console.warn('contacts not refreshed', e)); // the next sync will
  return { group, groups: done };
}

/**
 * Sync a list again: back to its label if that’s still in Google, or a new one. Everyone who’s on
 * it here or there ends up on it. Safe to repeat if it stops partway.
 */
export async function startSyncing(env: Env, user: UserRow, account: AccountRow, groups: Group[], g: Group): Promise<{ group: Group; groups: Group[] }> {
  const db = env.DB;
  const p = provider(account.provider);
  const ctx = { env, db, account };
  const list = await db.prepare('SELECT * FROM local_lists WHERE id = ?1 AND account_id = ?2').bind(g.id, account.id).first<LocalList>();
  if (!list) throw new HttpError(404, 'That list isn’t in this account. Sync and try again.');
  let label = list.google_id ? (await p.listGroups(ctx)).find((x) => x.id === list.google_id) : undefined;
  if (!label) {
    label = await p.createGroup(ctx, list.name);
    await db.prepare('UPDATE local_lists SET google_id = ?2 WHERE id = ?1').bind(g.id, label.id).run();
  } else if (label.name !== list.name) {
    label = await p.renameGroup(ctx, label.id, list.name);
  }

  const members = (
    await db
      .prepare('SELECT c.* FROM list_members m JOIN contacts c ON c.id = m.contact_id WHERE m.list_id = ?1')
      .bind(g.id)
      .all<ContactRow>()
  ).results;
  const live = members.filter((r) => !r.deleted_at && !r.merged_into && !r.archived_at && !r.draft);
  if (live.length) await p.modifyGroup(ctx, label.id, live.map((r) => r.provider_contact_id), []);
  // Drafts, and the copies that bring people back from the archive or a merge.
  await setDraftMembership(db, members.filter((r) => r.draft), label.id, true, account.provider);

  const next = sortLists([...groups.filter((x) => x.id !== g.id), label]);
  await db.batch([
    db
      .prepare(
        `UPDATE archives SET groups_json = json_insert(groups_json, '$[#]', ?2)
         WHERE contact_id IN (SELECT contact_id FROM list_members WHERE list_id = ?1) AND instr(groups_json, ?3) = 0`,
      )
      .bind(g.id, label.id, JSON.stringify(label.id)),
    ...(await renumber(db, user.id, account.id, g.id, label)),
    db.prepare('DELETE FROM list_members WHERE list_id = ?1').bind(g.id),
    db.prepare('DELETE FROM local_lists WHERE id = ?1').bind(g.id),
    saveLists(db, account.id, next),
  ]);
  await refreshContacts(env, account, live).catch((e) => console.warn('contacts not refreshed', e)); // the next sync will
  return { group: label, groups: next };
}
