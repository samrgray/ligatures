// Moving to another Google account: everything Ligatures keeps about people in one connected
// account goes to the same people in another, and then the first account is disconnected.
// Contacts in the old Google account are never touched. Before that, what the old contacts have in
// Google and the new ones don’t is added to them. Each addition is noted first in move_changes,
// so all of them can be taken back.

import type { AccountRow, Card, ContactRow, Env, Group, UserRow } from './types';
import type { Picks } from './providers/types';
import { provider } from './providers';
import { cached, mergeLocalData, saveFromProvider, sortKeyFor } from './contacts';
import { toDraft } from './demote';
import { KEEP, photoOf } from './edits';
import { HttpError, now } from './http';
import { photoKey } from './photos';
import { saveLists, swapIds, withLocalLists } from './lists';
import { forgetCopies, saveEverything } from './restore';

export interface Pair {
  id: string;
  into: string;
}

type Person = { id: string; card: Card; own: number; row: ContactRow };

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
        `SELECT c.*,
           (SELECT COUNT(*) FROM field_values x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM interactions x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM reminders x WHERE x.contact_id = c.id)
           + (SELECT COUNT(*) FROM relationships x WHERE x.a_id = c.id OR x.b_id = c.id)
           + (SELECT COUNT(*) FROM pronunciations x WHERE x.contact_id = c.id) AS own
         FROM contacts c WHERE c.account_id = ?1 AND ${LIVE} ORDER BY c.sort_key`,
      )
      .bind(account.id)
      .all<ContactRow & { own: number }>()
  ).results;
  const p = provider(account.provider);
  return rows.map((r) => ({ id: r.id, own: r.own, row: r, card: p.toCard(JSON.parse(r.data_json ?? '{}')) }));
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

/** Note a change before it’s made in Google, so a failure partway can’t leave one that isn’t known. */
async function noteChange(db: D1Database, user: UserRow, contactId: string, kind: string, change: unknown, beforePhoto: string | null = null): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare('INSERT INTO move_changes (id, user_id, contact_id, kind, change_json, before_photo, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(id, user.id, contactId, kind, JSON.stringify(change), beforePhoto, now())
    .run();
  return id;
}

const busy = (e: unknown) => e instanceof HttpError && e.code === 'google_busy';

export interface DetailItem extends Pair {
  /** Both as they were in the preview, so what’s added is what was shown. */
  etag: string;
  intoEtag: string;
  picks: Picks;
}

/**
 * Add what a few old contacts have to their matches in the new account. Says who’s done; `wait`
 * if Google wants a pause, and `etags` for anyone changed partway, to carry on from there.
 */
export async function moveDetails(env: Env, user: UserRow, from: AccountRow, to: AccountRow, items: DetailItem[]) {
  const db = env.DB;
  const { old, next } = await checkPairs(db, from, to, items);
  if (items.some((x) => old.get(x.id)!.etag !== x.etag || next.get(x.into)!.etag !== x.intoEtag)) throw changed();
  const p = provider(to.provider);
  const ctx = { env, db, account: to };
  const olds = await p.withUnsynced({ env, db, account: from }, items.map((x) => cached(old.get(x.id)!)));
  const news = await p.withUnsynced(ctx, items.map((x) => cached(next.get(x.into)!)));
  const done: string[] = [];
  const etags: Record<string, string> = {};
  for (const [i, item] of items.entries()) {
    let row = next.get(item.into)!;
    const { before, after, usePhoto } = p.addMissing(news[i], olds[i], item.picks);
    let note = '';
    try {
      const fields = p.differences(before, after);
      if (Object.keys(fields).length) {
        note = await noteChange(db, user, row.id, 'details', { fields });
        const saved = await p.writeMerged(ctx, { ...cached(row), raw: before }, after);
        const id = note;
        note = '';
        row = await saveFromProvider(db, row, saved, to.provider);
        etags[row.id] = row.etag ?? '';
        // Google may tidy what it’s given: remember it as it came back.
        const back = p.ownParts(saved.raw) as Record<string, unknown[] | undefined>;
        for (const [f, x] of Object.entries(fields)) if (back[f]) x.after = back[f]!;
        await db.prepare('UPDATE move_changes SET change_json = ?2 WHERE id = ?1').bind(id, JSON.stringify({ fields })).run();
      }
      if (usePhoto) {
        const image = (await p.photo(p.ownParts(olds[i]), 720))?.base64;
        if (!image) throw new HttpError(502, 'A photo couldn’t be read from the old account. Try again.');
        const raw = JSON.parse(row.data_json ?? '{}');
        const was = p.toCard(raw).photoUrl ? ((await p.photo(raw, 720))?.base64 ?? null) : null;
        if (p.toCard(raw).photoUrl && !was) throw new HttpError(502, 'The photo being replaced couldn’t be kept. Try again.');
        note = await noteChange(db, user, row.id, 'photo', { after: '' }, was);
        const saved = await p.setPhoto(ctx, cached(row), image);
        const id = note;
        note = '';
        row = await saveFromProvider(db, row, saved, to.provider);
        etags[row.id] = row.etag ?? '';
        await db.prepare('UPDATE move_changes SET change_json = ?2 WHERE id = ?1').bind(id, JSON.stringify({ after: await photoOf(p, saved.raw) })).run();
      }
    } catch (e) {
      // Google said no, so there’s nothing to undo. (If it’s not certain, the note stays: undoing checks.)
      if (note && e instanceof HttpError && ['google_busy', 'conflict'].includes(e.code ?? '')) await db.prepare('DELETE FROM move_changes WHERE id = ?1').bind(note).run();
      if (busy(e)) return { done, etags, wait: true };
      if (e instanceof HttpError && e.code === 'conflict') throw changed();
      throw e;
    }
    done.push(item.id);
  }
  return { done, etags, wait: false };
}

/** Create a few people who have no match in the new account, with everything the old contact has. Safe to repeat. */
export async function createPeople(env: Env, user: UserRow, from: AccountRow, to: AccountRow, ids: string[]) {
  const db = env.DB;
  const rows = (
    await db.prepare(`SELECT * FROM contacts WHERE account_id = ?1 AND ${LIVE} AND id IN (SELECT value FROM json_each(?2))`).bind(from.id, JSON.stringify(ids)).all<ContactRow>()
  ).results;
  if (rows.length !== new Set(ids).size) throw changed();
  const p = provider(to.provider);
  const raws = await p.withUnsynced({ env, db, account: from }, rows.map(cached));
  const pairs: Pair[] = [];
  const ctx = { env, db, account: to };
  for (const [i, r] of rows.entries()) {
    const raw = p.ownParts(raws[i]);
    let row = await db
      .prepare(
        `SELECT c.* FROM move_changes m JOIN contacts c ON c.id = m.contact_id
         WHERE m.user_id = ?1 AND m.kind = 'created' AND m.undone_at IS NULL AND json_extract(m.change_json, '$.from') = ?2 AND c.account_id = ?3 AND c.deleted_at IS NULL AND c.merged_into IS NULL`,
      )
      .bind(user.id, r.id, to.id)
      .first<ContactRow>();
    try {
      if (!row) {
        const id = crypto.randomUUID();
        const pc = await p.restore(ctx, raw, null, id, []);
        const card = p.toCard(pc.raw);
        const t = now();
        // A sync at the same moment may have saved it first, under the same ID (it’s stamped on the contact).
        await db.batch([
          db
            .prepare(
              `INSERT OR IGNORE INTO contacts (id, user_id, account_id, provider_contact_id, etag, display_name, sort_key, data_json, link_stamped, updated_at, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?9)`,
            )
            .bind(id, user.id, to.id, pc.providerContactId, pc.etag, card.displayName, sortKeyFor(card), JSON.stringify(pc.raw), t),
          db
            .prepare(`INSERT INTO move_changes (id, user_id, contact_id, kind, change_json, created_at) VALUES (?1, ?2, ?3, 'created', ?4, ?5)`)
            .bind(crypto.randomUUID(), user.id, id, JSON.stringify({ from: r.id }), t),
        ]);
        row = (await db.prepare('SELECT * FROM contacts WHERE id = ?1').bind(id).first<ContactRow>())!;
      }
      // By itself, so a pause here doesn’t leave them without it.
      if (p.toCard(raw).photoUrl && !p.toCard(JSON.parse(row.data_json ?? '{}')).photoUrl) {
        const photo = (await p.photo(raw, 720))?.base64;
        if (!photo) throw new HttpError(502, 'A photo couldn’t be read from the old account. Try again.');
        row = await saveFromProvider(db, row, await p.setPhoto(ctx, cached(row), photo), to.provider);
      }
    } catch (e) {
      if (busy(e)) return { pairs, wait: true };
      throw e;
    }
    pairs.push({ id: r.id, into: row.id });
  }
  return { pairs, wait: false };
}

const usable = (json: string | null) => (JSON.parse(json ?? '[]') as Group[]).filter((g) => g.id !== 'contactGroups/myContacts');

/** Old list ID → the list with the same name in the new account. */
function listMap(from: AccountRow, to: AccountRow): Map<string, Group> {
  const theirs = usable(to.groups_json).filter((g) => !g.local);
  const out = new Map<string, Group>();
  for (const g of usable(from.groups_json)) {
    // Lists that don’t sync come along as they are.
    if (g.local) {
      out.set(g.id, g);
      continue;
    }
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
  // Everyone who could be matched, with the fields sync leaves out, to show exactly what’s added.
  const p = provider(from.provider);
  const found = match(old, next);
  const whole = async (account: AccountRow, list: Person[]) => {
    const raws = await p.withUnsynced({ env, db, account }, list.map((x) => cached(x.row)));
    return new Map(list.map((x, i) => [x, raws[i]]));
  };
  const olds = await whole(from, found.filter((f) => f.options.length).map((f) => f.p));
  const news = await whole(to, [...new Set(found.flatMap((f) => f.options.map(([x]) => x)))]);
  const describe = (p: Person) => ({
    id: p.id,
    name: p.card.displayName || 'No name',
    detail: p.card.emails[0]?.value || p.card.phones[0]?.value || p.card.organization || '',
  });
  return {
    from: { id: from.id, people: old.length, connectedAt: from.created_at },
    to: { id: to.id, people: next.length, connectedAt: to.created_at },
    people: found.map(({ p: person, options, pick }) => ({
      ...describe(person),
      etag: person.row.etag,
      own: person.own,
      pick: pick?.id ?? null,
      options: options.map(([x]) => {
        const { adds, choices } = p.addMissing(news.get(x), olds.get(person), {});
        return { ...describe(x), etag: x.row.etag, own: x.own, adds, choices };
      }),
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
export async function moveLists(env: Env, user: UserRow, from: AccountRow, to: AccountRow, pairs: Pair[]): Promise<{ skipped: string[] }> {
  const { old, next } = await checkPairs(env.DB, from, to, pairs);
  const p = provider(to.provider);
  const ctx = { env, db: env.DB, account: to };
  const skipped: string[] = [];
  // Fresh from the provider, so a list made by an earlier try (or elsewhere) isn’t made twice.
  let groups = await withLocalLists(env.DB, to.id, await p.listGroups(ctx));
  const save = () => env.DB.prepare('UPDATE accounts SET groups_json = ?2 WHERE id = ?1').bind(to.id, (to.groups_json = JSON.stringify(groups))).run();
  await save();
  for (const g of usable(from.groups_json).filter((x) => !x.local)) {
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
      await env.DB
        .prepare(
          `INSERT INTO move_changes (id, user_id, contact_id, kind, change_json, created_at)
           SELECT lower(hex(randomblob(16))), ?1, value, 'list', ?3, ?4 FROM json_each(?2)`,
        )
        .bind(user.id, JSON.stringify(add.map((r) => r.id)), JSON.stringify({ list: there.id }), now())
        .run();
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
 * disconnected. A copy of how things were is kept, to go back to. `keep` become drafts; `leave` stay only in the old Google account.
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
  const copy = await saveEverything(db, user, from);
  const stmts: D1PreparedStatement[] = [
    ...copy.stmts,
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
    db.prepare('UPDATE local_lists SET account_id = ?2, google_id = NULL WHERE account_id = ?1').bind(from.id, to.id),
    db.prepare(`UPDATE contacts SET account_id = ?2 WHERE ${mine}`).bind(from.id, to.id),
    // Whoever’s left (matched people’s old rows, and those left behind) goes with the account.
    db.prepare('DELETE FROM contacts WHERE account_id = ?1').bind(from.id),
    db.prepare('DELETE FROM accounts WHERE id = ?1 AND user_id = ?2').bind(from.id, user.id),
  );
  const row = await db.prepare('SELECT prefs FROM users WHERE id = ?1').bind(user.id).first<{ prefs: string | null }>();
  if (row?.prefs) {
    // List colors, order, nesting and views name the account and its lists by ID.
    const swap = new Map<string, string>([[from.id, to.id], ...lists.map(([was, g]) => [was, g.id] as [string, string])]);
    stmts.push(db.prepare('UPDATE users SET prefs = ?2 WHERE id = ?1').bind(user.id, swapIds(row.prefs, swap)));
  }
  await db.batch(stmts);
  await saveLists(db, to.id, await withLocalLists(db, to.id, usable(to.groups_json))).run();
  // The old account’s access is given up when the copy goes. One from an earlier move goes now.
  await forgetCopies(env, user.id, { except: copy.id }).catch((e) => console.warn('older copy not removed', e));
  return { moved: pairs.length, drafts: keep.length, left: leave.length };
}

// ---------------------------------------------------------------- undoing what it added in Google

const OPEN = 'user_id = ?1 AND undone_at IS NULL AND created_at > ?2';

/** What a move added in Google that can still be undone, for Settings. */
export async function undoableMove(db: D1Database, userId: string): Promise<{ people: number; at: number } | null> {
  const r = await db.prepare(`SELECT COUNT(DISTINCT contact_id) AS people, MAX(created_at) AS at FROM move_changes WHERE ${OPEN}`).bind(userId, now() - KEEP).first<{ people: number; at: number }>();
  return r?.people ? r : null;
}

type ChangeRow = { id: string; contact_id: string; kind: string; change_json: string; before_photo: string | null };

/**
 * Take back a few of the additions, latest first: call again while `left`. Contacts it created
 * become drafts, so nothing entered since is lost. Anything changed since is left alone (`kept`).
 */
export async function undoMove(env: Env, user: UserRow) {
  const db = env.DB;
  const since = now() - KEEP;
  const rows = (
    await db.prepare(`SELECT id, contact_id, kind, change_json, before_photo FROM move_changes WHERE ${OPEN} ORDER BY created_at DESC, rowid DESC LIMIT 200`).bind(user.id, since).all<ChangeRow>()
  ).results;
  const kept: string[] = [];
  const finished = (ids: string[]) => db.prepare('UPDATE move_changes SET undone_at = ?2, before_photo = NULL WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(ids), now()).run();
  const load = async (id: string) => {
    const row = await db.prepare(`SELECT * FROM contacts WHERE id = ?1 AND user_id = ?2 AND ${LIVE}`).bind(id, user.id).first<ContactRow>();
    const account = row && (await db.prepare('SELECT * FROM accounts WHERE id = ?1').bind(row.account_id).first<AccountRow>());
    return row && account ? { row, account } : null;
  };
  let wait = false;
  try {
    const list = rows[0]?.kind === 'list' ? (JSON.parse(rows[0].change_json) as { list: string }).list : '';
    if (list) {
      // Everyone on the same list, at once.
      const same = rows.filter((x) => x.kind === 'list' && (JSON.parse(x.change_json) as { list: string }).list === list);
      const found = (await Promise.all(same.map((x) => load(x.contact_id)))).filter((x) => x !== null);
      if (found.length) {
        const { account } = found[0];
        try {
          await provider(account.provider).modifyGroup({ env, db, account }, list, [], found.map((x) => x.row.provider_contact_id));
        } catch (e) {
          if (!(e instanceof HttpError) || e.status !== 404) throw e; // the list is gone, and so are its members
        }
      }
      await finished(same.map((x) => x.id));
    } else {
      for (const x of rows.filter((y) => y.kind !== 'list').slice(0, 5)) {
        const it = await load(x.contact_id);
        if (it) await undoOne(env, x, it.row, it.account, kept);
        await finished([x.id]);
      }
    }
  } catch (e) {
    if (!busy(e)) throw e;
    wait = true;
  }
  return { left: (await undoableMove(db, user.id))?.people ?? 0, kept, wait };
}

async function undoOne(env: Env, x: ChangeRow, stored: ContactRow, account: AccountRow, kept: string[]) {
  const db = env.DB;
  const p = provider(account.provider);
  const ctx = { env, db, account };
  // From the contact as it is in Google now, so nothing newer is missed.
  const [fresh] = await p.getMany(ctx, [stored.provider_contact_id]);
  if (!fresh) return; // deleted there since
  const row = await saveFromProvider(db, stored, fresh, account.provider);
  const name = row.display_name || 'Someone';
  if (x.kind === 'created') {
    await toDraft(env, account, row);
  } else if (x.kind === 'photo') {
    const { after } = JSON.parse(x.change_json) as { after: string };
    const url = p.toCard(fresh.raw).photoUrl;
    if (!after || !url || (await photoKey(url)) !== after) kept.push(name);
    else await saveFromProvider(db, row, x.before_photo ? await p.setPhoto(ctx, cached(row), x.before_photo) : await p.deletePhoto(ctx, cached(row)), account.provider);
  } else {
    const [whole] = await p.withUnsynced(ctx, [cached(row)]);
    const back = p.takeBack(whole, (JSON.parse(x.change_json) as { fields: Record<string, { before: unknown[]; after: unknown[] }> }).fields);
    if (back.kept) kept.push(name);
    if (Object.keys(p.differences(back.before, back.after)).length) {
      await saveFromProvider(db, row, await p.writeMerged(ctx, { ...cached(row), raw: back.before }, back.after), account.provider);
    }
  }
}
