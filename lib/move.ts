// Moving to another Google account: everything Ligatures keeps about people in one connected
// account goes to the same people in another, and then the first account is disconnected.
// Contacts in the old Google account are never touched. In the new one, only lists change, and
// only if asked for.

import type { AccountRow, Card, ContactRow, Env, Group, UserRow } from './types';
import { provider } from './providers';
import { mergeLocalData } from './contacts';
import { HttpError, now } from './http';

export interface Pair {
  id: string;
  into: string;
}

type Person = { id: string; card: Card; own: number };

const words = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const digits = (s: string) => s.replace(/\D/g, '').slice(-10);
const emailsOf = (c: Card) => c.emails.map((e) => words(e.value));
const phonesOf = (c: Card) => c.phones.map((p) => digits(p.value)).filter((d) => d.length >= 7);

export async function movingAccounts(db: D1Database, user: UserRow, from: unknown, to: unknown): Promise<{ from: AccountRow; to: AccountRow }> {
  const get = (id: unknown) => db.prepare('SELECT * FROM accounts WHERE id = ?1 AND user_id = ?2').bind(String(id ?? ''), user.id).first<AccountRow>();
  const [a, b] = [await get(from), await get(to)];
  if (!a || !b || a.id === b.id) throw new HttpError(400, 'Choose two different accounts.');
  if (a.provider !== b.provider) throw new HttpError(400, 'Both accounts have to be of the same kind.');
  if (!b.last_synced_at) throw new HttpError(409, 'The new account hasn’t synced yet. Sync, then try again.');
  return { from: a, to: b };
}

const LIVE = 'deleted_at IS NULL AND merged_into IS NULL AND archived_at IS NULL AND draft = 0';

/** Everyone in the account’s Google contacts, with how much Ligatures-only data each has. */
async function people(db: D1Database, account: AccountRow): Promise<Person[]> {
  const rows = (
    await db
      .prepare(
        `SELECT c.id, c.data_json,
           (SELECT COUNT(*) FROM field_values x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM interactions x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM reminders x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM relationships x WHERE x.a_id = c.id OR x.b_id = c.id)
           + (SELECT COUNT(*) FROM pronunciations x WHERE x.contact_id = c.id) AS own
         FROM contacts c WHERE c.account_id = ?1 AND ${LIVE} ORDER BY c.sort_key`,
      )
      .bind(account.id)
      .all<{ id: string; data_json: string; own: number }>()
  ).results;
  const p = provider(account.provider);
  return rows.map((r) => ({ id: r.id, own: r.own, card: p.toCard(JSON.parse(r.data_json ?? '{}')) }));
}

/** What the old copy of someone has in Google that the new one doesn’t. */
function onlyIn(a: Card, b: Card): string[] {
  const out: string[] = [];
  const missing = (label: string, mine: string[], theirs: string[]) => {
    const n = mine.filter((x) => x && !theirs.includes(x)).length;
    if (n) out.push(label);
  };
  missing('phone', phonesOf(a), phonesOf(b));
  missing('email', emailsOf(a), emailsOf(b));
  missing('address', a.addresses.map((x) => words(x.value)), b.addresses.map((x) => words(x.value)));
  missing('link', a.urls.map((x) => words(x.value)), b.urls.map((x) => words(x.value)));
  if (a.notes.trim() && a.notes.trim() !== b.notes.trim()) out.push('notes');
  if (a.organization.trim() && words(a.organization) !== words(b.organization)) out.push('company');
  if (a.title.trim() && words(a.title) !== words(b.title)) out.push('job title');
  if (a.birthday && a.birthday !== b.birthday) out.push('birthday');
  if (a.photoUrl && !b.photoUrl) out.push('photo');
  return out;
}

/**
 * Who’s who. A shared email or phone and a name in common is a match; so is a name only one
 * person has on each side. A shared phone alone (a household, an office) is only a suggestion.
 */
export function match(old: Person[], next: Person[]) {
  const by = (key: (c: Card) => string[]) => {
    const m = new Map<string, Person[]>();
    for (const p of next) for (const k of new Set(key(p.card))) if (k) m.set(k, [...(m.get(k) ?? []), p]);
    return m;
  };
  const nameOf = (c: Card) => [words(c.displayName)];
  const [emails, phones, names] = [by(emailsOf), by(phonesOf), by(nameOf)];
  const sameOld = new Map<string, number>();
  for (const p of old) sameOld.set(words(p.card.displayName), (sameOld.get(words(p.card.displayName)) ?? 0) + 1);

  const found = old.map((p) => {
    const scores = new Map<Person, number>();
    const add = (list: Person[] | undefined, n: number) => list?.forEach((x) => scores.set(x, (scores.get(x) ?? 0) + n));
    for (const e of new Set(emailsOf(p.card))) add(emails.get(e), 3);
    for (const d of new Set(phonesOf(p.card))) add(phones.get(d), 3);
    const name = words(p.card.displayName);
    const mine = new Set(name.split(' '));
    for (const x of scores.keys()) if (words(x.card.displayName).split(' ').some((w) => mine.has(w))) scores.set(x, scores.get(x)! + 2);
    const same = name ? names.get(name) : undefined;
    add(same, 4);
    const only = same?.length === 1 && sameOld.get(name) === 1;
    const options = [...scores].sort((a, b) => b[1] - a[1]).slice(0, 5);
    // Sure enough to choose for you, and clearly ahead of the next one.
    const [first, second] = options;
    const sure = first && (first[1] >= 5 || (only && first[0] === same![0])) && (!second || second[1] < first[1]);
    return { p, options, pick: sure ? first[0] : null, score: first?.[1] ?? 0 };
  });
  // Nobody gets two people’s data: the better match has them.
  const taken = new Map<Person, (typeof found)[number]>();
  for (const f of found) {
    if (!f.pick) continue;
    const other = taken.get(f.pick);
    if (other && other.score >= f.score) f.pick = null;
    else {
      if (other) other.pick = null;
      taken.set(f.pick, f);
    }
  }
  return found;
}

const usable = (json: string | null) => (JSON.parse(json ?? '[]') as Group[]).filter((g) => g.id !== 'contactGroups/myContacts');

/** Old list ID → the list with the same name in the new account. */
function listMap(from: AccountRow, to: AccountRow): Map<string, Group> {
  const theirs = usable(to.groups_json);
  const out = new Map<string, Group>();
  for (const g of usable(from.groups_json)) {
    // Google’s own lists have the same ID in every account, and aren’t listed until they’re used.
    const same = g.system ? g : theirs.find((x) => words(x.name) === words(g.name));
    if (same) out.set(g.id, same);
  }
  return out;
}

export async function previewMove(env: Env, from: AccountRow, to: AccountRow) {
  const db = env.DB;
  const [old, next] = [await people(db, from), await people(db, to)];
  const only = await db
    .prepare(
      `SELECT SUM(CASE WHEN draft = 1 AND archived_at IS NULL THEN 1 ELSE 0 END) AS drafts, SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived
       FROM contacts WHERE account_id = ?1 AND deleted_at IS NULL AND merged_into IS NULL AND (draft = 1 OR archived_at IS NOT NULL)`,
    )
    .bind(from.id)
    .first<{ drafts: number | null; archived: number | null }>();
  const map = listMap(from, to);
  const describe = (p: Person) => ({
    id: p.id,
    name: p.card.displayName || 'No name',
    detail: p.card.emails[0]?.value || p.card.phones[0]?.value || p.card.organization || '',
  });
  return {
    from: { id: from.id, people: old.length, connectedAt: from.created_at },
    to: { id: to.id, people: next.length, connectedAt: to.created_at },
    people: match(old, next).map(({ p, options, pick }) => ({
      ...describe(p),
      own: p.own,
      pick: pick?.id ?? null,
      options: options.map(([x]) => ({ ...describe(x), own: x.own, only: onlyIn(p.card, x.card) })),
    })),
    drafts: only?.drafts ?? 0,
    archived: only?.archived ?? 0,
    lists: usable(from.groups_json).map((g) => ({ name: g.name, there: map.has(g.id) })),
  };
}

/** The old account’s people these pairs name, checked: each side once, and in the right account. */
async function checkPairs(db: D1Database, from: AccountRow, to: AccountRow, pairs: Pair[]) {
  const load = async (account: AccountRow) =>
    new Map((await db.prepare(`SELECT * FROM contacts WHERE account_id = ?1 AND ${LIVE}`).bind(account.id).all<ContactRow>()).results.map((r) => [r.id, r]));
  const [old, next] = [await load(from), await load(to)];
  if (new Set(pairs.map((x) => x.id)).size !== pairs.length) throw new HttpError(400, 'Someone is listed twice.');
  if (new Set(pairs.map((x) => x.into)).size !== pairs.length) throw new HttpError(400, 'Two people are matched to the same contact. Change one of them.');
  if (pairs.some((x) => !old.has(x.id) || !next.has(x.into))) throw changed();
  return { old, next };
}
const changed = () => new HttpError(409, 'Your contacts changed since you opened this. Look it over again.', 'conflict');

/** Make the old account’s lists in the new one, and put the same people on them. Changes Google; safe to repeat. */
export async function moveLists(env: Env, from: AccountRow, to: AccountRow, pairs: Pair[]): Promise<{ skipped: string[] }> {
  const { old, next } = await checkPairs(env.DB, from, to, pairs);
  const p = provider(to.provider);
  const ctx = { env, db: env.DB, account: to };
  const skipped: string[] = [];
  // Fresh from the provider, so a list made by an earlier try (or elsewhere) isn’t made twice.
  let groups = await p.listGroups(ctx);
  const save = () => env.DB.prepare('UPDATE accounts SET groups_json = ?2 WHERE id = ?1').bind(to.id, (to.groups_json = JSON.stringify(groups))).run();
  await save();
  for (const g of usable(from.groups_json)) {
    let there = listMap(from, to).get(g.id)!;
    if (!there) {
      there = await p.createGroup(ctx, g.name);
      groups = [...groups, there];
      await save();
    }
    const add = pairs
      .filter((x) => p.toCard(JSON.parse(old.get(x.id)!.data_json ?? '{}')).groups.includes(g.id))
      .map((x) => next.get(x.into)!)
      .filter((r) => !p.toCard(JSON.parse(r.data_json ?? '{}')).groups.includes(there.id));
    if (!add.length) continue;
    try {
      await p.modifyGroup(ctx, there.id, add.map((r) => r.provider_contact_id), []);
    } catch (e) {
      // Google’s own lists, other than Favorites, may not take new people.
      if (!g.system) throw e;
      skipped.push(g.name);
    }
  }
  return { skipped };
}

/** Copy people who’ll become drafts, whole, while the old account is still connected. Nothing changes yet. */
export async function keepCopies(env: Env, user: UserRow, from: AccountRow, ids: string[]) {
  const p = provider(from.provider);
  const ctx = { env, db: env.DB, account: from };
  const rows = (
    await env.DB.prepare(`SELECT * FROM contacts WHERE account_id = ?1 AND ${LIVE} AND id IN (SELECT value FROM json_each(?2))`).bind(from.id, JSON.stringify(ids)).all<ContactRow>()
  ).results;
  if (rows.length !== new Set(ids).size) throw changed();
  for (const r of rows) {
    const snap = await p.snapshot(ctx, r.provider_contact_id);
    await env.DB
      .prepare(
        `INSERT INTO archives (contact_id, user_id, person_json, groups_json, photo, archived_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5)
         ON CONFLICT(contact_id) DO UPDATE SET person_json = excluded.person_json, groups_json = excluded.groups_json, photo = NULL, archived_at = excluded.archived_at`,
      )
      .bind(r.id, user.id, JSON.stringify(p.setDraftPhoto(snap.raw, snap.photo)), JSON.stringify(p.toCard(snap.raw).groups), now())
      .run();
  }
}

/**
 * The move itself, in one transaction: all of it happens or none does. Then the old account is
 * disconnected. `keep` become drafts; `leave` stay only in the old Google account.
 */
export async function finishMove(env: Env, user: UserRow, from: AccountRow, to: AccountRow, pairs: Pair[], keep: string[], leave: string[]) {
  const db = env.DB;
  const { old } = await checkPairs(db, from, to, pairs);
  // Everyone has to be accounted for, so nobody who appeared since is lost unseen.
  const named = [...pairs.map((x) => x.id), ...keep, ...leave];
  if (new Set(named).size !== named.length || named.length !== old.size || named.some((id) => !old.has(id))) throw changed();
  const j = JSON.stringify(keep);
  const copies = await db
    .prepare('SELECT COUNT(*) AS n FROM archives WHERE user_id = ?2 AND contact_id IN (SELECT value FROM json_each(?1))')
    .bind(j, user.id)
    .first<{ n: number }>();
  if (copies?.n !== keep.length) throw new HttpError(409, 'Not everyone was copied yet. Try again.', 'conflict');

  const t = now();
  const lists = [...listMap(from, to)];
  const matched = JSON.stringify(pairs.map((x) => x.id));
  const ids = `(SELECT value FROM json_each(?1))`;
  // Drafts and archived people come along as they are.
  const mine = `account_id = ?1 AND deleted_at IS NULL AND merged_into IS NULL AND (draft = 1 OR archived_at IS NOT NULL)`;
  const stmts: D1PreparedStatement[] = [
    // The new account’s copy of the notes is the one that counts, and its mentions are recorded already.
    db.prepare(`DELETE FROM mentions WHERE source = 'notes' AND contact_id IN ${ids}`).bind(matched),
    ...(pairs.length ? mergeLocalData(db, user.id, pairs, t) : []),
    // Mentions of someone who moved now mean them in the new account.
    db
      .prepare(
        `UPDATE mentions SET target_id = (SELECT json_extract(value, '$.into') FROM json_each(?1) WHERE json_extract(value, '$.id') = mentions.target_id)
         WHERE user_id = ?2 AND target_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`,
      )
      .bind(JSON.stringify(pairs), user.id),
    db.prepare(`DELETE FROM mentions WHERE user_id = ?2 AND target_id IN ${ids}`).bind(JSON.stringify(leave), user.id),
    // The ones to keep become drafts, from the copies just made.
    db
      .prepare(
        `UPDATE contacts SET data_json = (SELECT person_json FROM archives a WHERE a.contact_id = contacts.id), provider_contact_id = 'draft:' || id,
           draft = 1, link_stamped = 1, etag = lower(hex(randomblob(16))), updated_at = ?2 WHERE id IN ${ids}`,
      )
      .bind(j, t),
    db.prepare(`DELETE FROM archives WHERE contact_id IN ${ids}`).bind(j),
    db.prepare(`DELETE FROM photo_originals WHERE contact_id IN ${ids}`).bind(j),
  ];
  // Undo records hold the old account’s data and IDs, so they can’t be used after this.
  const has = new Set((await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('merges', 'edits')`).all<{ name: string }>()).results.map((r) => r.name));
  for (const table of has) stmts.push(db.prepare(`DELETE FROM ${table} WHERE contact_id IN (SELECT id FROM contacts WHERE account_id = ?1)`).bind(from.id));
  // Lists by the same name take over from the old ones, wherever Ligatures refers to them.
  for (const [was, g] of lists) {
    if (was !== g.id) {
      const [a, b] = [JSON.stringify(was), JSON.stringify(g.id)];
      stmts.push(
        db.prepare(`UPDATE contacts SET data_json = replace(data_json, ?2, ?3) WHERE ${mine} AND instr(data_json, ?2) > 0`).bind(from.id, a, b),
        db
          .prepare(
            `UPDATE archives SET person_json = replace(person_json, ?2, ?3), groups_json = replace(groups_json, ?2, ?3)
             WHERE instr(groups_json, ?2) > 0 AND contact_id IN (SELECT id FROM contacts WHERE ${mine})`,
          )
          .bind(from.id, a, b),
      );
    }
    stmts.push(
      db.prepare('UPDATE field_defs SET account_id = ?3, list_id = ?4, list_name = ?5 WHERE user_id = ?6 AND account_id = ?1 AND list_id = ?2').bind(from.id, was, to.id, g.id, g.name, user.id),
    );
  }
  stmts.push(
    // A field for a list that isn’t in the new account goes on everyone, so what’s in it still shows.
    db.prepare('UPDATE field_defs SET account_id = NULL, list_id = NULL, list_name = NULL WHERE user_id = ?2 AND account_id = ?1').bind(from.id, user.id),
    db.prepare(`UPDATE contacts SET account_id = ?2 WHERE ${mine}`).bind(from.id, to.id),
    // Whoever’s left (matched people’s old rows, and those left behind) goes with the account.
    db.prepare('DELETE FROM contacts WHERE account_id = ?1').bind(from.id),
    db.prepare('DELETE FROM accounts WHERE id = ?1 AND user_id = ?2').bind(from.id, user.id),
  );
  const row = await db.prepare('SELECT prefs FROM users WHERE id = ?1').bind(user.id).first<{ prefs: string | null }>();
  if (row?.prefs) {
    // List colors, order, nesting and views name the account and its lists by ID. All at once, so
    // a new ID is never taken for an old one.
    const swap = new Map<string, string>([[from.id, to.id], ...lists.map(([was, g]) => [was, g.id] as [string, string])]);
    const any = [...swap.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const prefs = row.prefs.replace(new RegExp(`(?:${any.join('|')})(?![\\w-])`, 'g'), (s) => swap.get(s)!);
    stmts.push(db.prepare('UPDATE users SET prefs = ?2 WHERE id = ?1').bind(user.id, prefs));
  }
  await db.batch(stmts);
  const p = provider(from.provider);
  const disconnected = await p.disconnect(env, from).catch(() => false);
  return { moved: pairs.length, drafts: keep.length, left: leave.length, stillConnected: disconnected ? [] : [p.name] };
}
