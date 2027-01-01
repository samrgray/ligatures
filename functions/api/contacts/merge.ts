import type { AccountRow, Card, ContactRow, Data, Env, Group, UserRow } from '../../../lib/types';
import type { MergePick, Provider, ProviderCtx } from '../../../lib/providers/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { cached, mergeLocalData, ownedContacts, saveDraft, saveFromProvider } from '../../../lib/contacts';
import { localListsOf } from '../../../lib/lists';
import { NOTES, rememberMentions } from '../../../lib/mentions';

// POST /api/contacts/merge
//   { ids, preview: true }  → what merging them would do: where they differ (to choose), and
//                             what the merged contact gets from all of them.
//   { ids, etags, picks }   → merge them into one. The first in `keep` order survives (it keeps
//                             its place in Google, and on your iPhone and Mac); the others are
//                             folded in and deleted from Google, which keeps them in its Trash for
//                             30 days. Ligatures also keeps a copy of each in its archive table.
// Everyone must be unchanged since the preview (`etags`), in Ligatures and in Google.

const MAX = 10;

interface Option {
  index: number;
  text: string;
  photo?: string;
}
interface Choice {
  key: string;
  label: string;
  options: Option[];
  default: number;
}

interface Loaded {
  rows: ContactRow[];
  account: AccountRow;
  p: Provider;
  cards: Card[];
  raws: unknown[];
  fields: Map<string, Record<string, string>>;
  keep: number;
}

async function load(env: Env, user: UserRow, ids: string[]): Promise<Loaded> {
  if (ids.length < 2 || ids.length > MAX) throw new HttpError(400, `Choose 2 to ${MAX} people to merge.`);
  const owned = await ownedContacts(env.DB, user, ids);
  const rows = ids.map((id) => owned.find((r) => r.id === id)!);
  if (new Set(rows.map((r) => r.account_id)).size > 1) {
    throw new HttpError(400, 'Only people in the same Google account can be merged.');
  }
  const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?1 AND user_id = ?2').bind(rows[0].account_id, user.id).first<AccountRow>();
  if (!account) throw new HttpError(404, 'Account not found.');
  const p = provider(account.provider);
  const raws = rows.map((r) => JSON.parse(r.data_json ?? '{}'));
  const cards = raws.map((raw) => p.toCard(raw));
  const values = (
    await env.DB
      .prepare(
        `SELECT contact_id, field_id, value FROM field_values WHERE user_id = ?1 AND contact_id IN (SELECT value FROM json_each(?2))`,
      )
      .bind(user.id, JSON.stringify(ids))
      .all<{ contact_id: string; field_id: string; value: string }>()
  ).results;
  const fields = new Map(ids.map((id) => [id, {} as Record<string, string>]));
  for (const v of values) if (v.value !== '') fields.get(v.contact_id)![v.field_id] = v.value;

  // Who survives: someone already in Google (not a draft), then whoever has the most of your
  // own data on them, then whoever Ligatures has known longest.
  const extra = (
    await env.DB
      .prepare(
        `SELECT c.id,
           (SELECT COUNT(*) FROM field_values fv WHERE fv.contact_id = c.id)
           + (SELECT COUNT(*) FROM relationships r WHERE r.a_id = c.id OR r.b_id = c.id)
           + (SELECT COUNT(*) FROM reminders rm WHERE rm.contact_id = c.id)
           + (SELECT COUNT(*) FROM list_members lm WHERE lm.contact_id = c.id)
           + (SELECT COUNT(*) FROM pronunciations pr WHERE pr.contact_id = c.id) AS n
         FROM contacts c WHERE c.user_id = ?1 AND c.id IN (SELECT value FROM json_each(?2))`,
      )
      .bind(user.id, JSON.stringify(ids))
      .all<{ id: string; n: number }>()
  ).results;
  const weight = (r: ContactRow) => extra.find((x) => x.id === r.id)?.n ?? 0;
  const order = rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.draft ?? 0) - (b.r.draft ?? 0) || weight(b.r) - weight(a.r) || a.r.created_at - b.r.created_at || a.i - b.i);
  return { rows, account, p, cards, raws, fields, keep: order[0].i };
}

/** The survivor’s data, and where everything of the others’ that a merge moves is now. */
async function beforeLocal(db: D1Database, userId: string, survivorId: string, gone: string[]) {
  const j = JSON.stringify(gone);
  const all = JSON.stringify([survivorId, ...gone]);
  const rows = async <T>(sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).all<T>()).results;
  return {
    fieldsBefore: Object.fromEntries(
      (await rows<{ field_id: string; value: string }>('SELECT field_id, value FROM field_values WHERE contact_id = ?1', survivorId)).map((v) => [v.field_id, v.value]),
    ),
    // Lists that don’t sync, which the survivor joins.
    localJoined: (
      await rows<{ list_id: string }>(
        `SELECT DISTINCT list_id FROM list_members WHERE contact_id IN (SELECT value FROM json_each(?1))
           AND list_id NOT IN (SELECT list_id FROM list_members WHERE contact_id = ?2)`, j, survivorId,
      )
    ).map((x) => x.list_id),
    hadPronunciation: Boolean(await db.prepare('SELECT 1 FROM pronunciations WHERE contact_id = ?1').bind(survivorId).first()),
    interactions: await rows<{ id: string; contact_id: string }>('SELECT id, contact_id FROM interactions WHERE contact_id IN (SELECT value FROM json_each(?1))', j),
    reminders: await rows<{ id: string; contact_id: string }>('SELECT id, contact_id FROM reminders WHERE contact_id IN (SELECT value FROM json_each(?1))', j),
    mentionsHeld: await rows<{ contact_id: string; source: string; name: string }>(
      'SELECT contact_id, source, name FROM mentions WHERE contact_id IN (SELECT value FROM json_each(?1))', j,
    ),
    mentionsOf: await rows<{ contact_id: string; source: string; name: string; target_id: string }>(
      'SELECT contact_id, source, name, target_id FROM mentions WHERE user_id = ?2 AND target_id IN (SELECT value FROM json_each(?1))', j, userId,
    ),
    relationships: await rows<Record<string, unknown>>(
      `SELECT * FROM relationships WHERE user_id = ?2 AND (a_id IN (SELECT value FROM json_each(?1)) OR b_id IN (SELECT value FROM json_each(?1)))`, all, userId,
    ),
  };
}

export type MergeRecord = Awaited<ReturnType<typeof beforeLocal>> & {
  fieldsAfter: Record<string, string>;
  pronunciationAfter: number | null;
  addedLists: string[];
  photoChanged: boolean;
  /** before_json has every field, not only the ones sync fetches (merges before Dec 31, 2026 don’t). */
  complete?: boolean;
};

const nameOf = (c: Card) => [c.givenName, c.familyName].filter(Boolean).join(' ') || c.displayName;
const orgOf = (c: Card) => [c.title, c.organization].filter(Boolean).join(', ');

/** The single-valued parts where they differ, each with who has which value. */
async function choices(env: Env, user: UserRow, L: Loaded): Promise<Choice[]> {
  const out: Choice[] = [];
  const add = (key: string, label: string, value: (i: number) => string, extra?: (i: number) => Partial<Option>) => {
    const options: Option[] = [];
    const seen = new Map<string, number>();
    L.rows.forEach((_, i) => {
      const v = value(i).trim();
      if (!v) return;
      const k = v.toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(k)) return;
      seen.set(k, i);
      options.push({ index: i, text: v, ...(extra?.(i) ?? {}) });
    });
    if (options.length < 2) return;
    const own = options.find((o) => o.index === L.keep);
    out.push({ key, label, options, default: (own ?? options[0]).index });
  };
  add('name', 'Name', (i) => nameOf(L.cards[i]));
  add('organization', 'Job', (i) => orgOf(L.cards[i]));
  add('birthday', 'Birthday', (i) => L.cards[i].birthday);
  add('notes', 'Notes', (i) => L.cards[i].notes);
  const notes = out.find((c) => c.key === 'notes');
  if (notes) {
    notes.options.push({ index: -1, text: 'Keep all' });
    notes.default = -1;
  }
  // Photos: the URL is the photo, so “differ” means different pictures.
  add('photo', 'Photo', (i) => L.cards[i].photoUrl, (i) => ({ text: nameOf(L.cards[i]) || 'Photo', photo: L.cards[i].photoUrl }));

  const defs = (
    await env.DB.prepare('SELECT id, label, type FROM field_defs WHERE user_id = ?1 ORDER BY position').bind(user.id).all<{ id: string; label: string; type: string }>()
  ).results;
  for (const d of defs) {
    const show = (v: string | undefined) => (d.type === 'checkbox' ? (v === '1' ? 'Yes' : v === undefined ? '' : 'No') : v ?? '');
    add(`f:${d.id}`, d.label, (i) => show(L.fields.get(L.rows[i].id)![d.id]));
  }
  return out;
}

function picksFrom(body: unknown, all: Choice[]): Record<string, number> {
  const given = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const picks: Record<string, number> = {};
  for (const c of all) {
    const v = given[c.key];
    picks[c.key] = typeof v === 'number' && c.options.some((o) => o.index === v) ? v : c.default;
  }
  return picks;
}

/** The merged contact, in the provider’s shape, with the survivor first. */
function mergedRaw(L: Loaded, picks: Record<string, number>): { raw: unknown; order: number[] } {
  const order = [L.keep, ...L.rows.map((_, i) => i).filter((i) => i !== L.keep)];
  const at = (key: string) => {
    const v = picks[key];
    if (v === undefined) return 0; // nothing to choose: the survivor’s, or whoever has one
    return v === -1 ? -1 : order.indexOf(v);
  };
  const pick: MergePick = { name: at('name'), organization: at('organization'), birthday: at('birthday'), notes: at('notes') };
  return { raw: L.p.mergeRaw(order.map((i) => L.raws[i]), pick), order };
}

function summary(L: Loaded, raw: unknown, groups: Group[], local: string[]) {
  const c = L.p.toCard(raw);
  const names = new Map(groups.map((g) => [g.id, g.name]));
  return {
    phones: c.phones.map((x) => x.value),
    emails: c.emails.map((x) => x.value),
    addresses: c.addresses.map((x) => x.value.replace(/\s*\n\s*/g, ', ')),
    urls: c.urls.map((x) => x.value),
    lists: [...c.groups, ...local].map((g) => names.get(g)).filter((n): n is string => Boolean(n)),
  };
}

export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ ids?: unknown; preview?: unknown; etags?: unknown; picks?: unknown }>(request);
  if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'Choose people to merge.');
  const ids = [...new Set(body.ids as string[])];
  const L = await load(env, user, ids);
  const groups = JSON.parse(L.account.groups_json ?? '[]') as Group[];
  const all = await choices(env, user, L);

  if (body.preview) {
    const { raw } = mergedRaw(L, picksFrom({}, all));
    return json({
      keep: L.keep,
      people: L.rows.map((r, i) => ({ id: r.id, etag: r.etag, name: nameOf(L.cards[i]), draft: Boolean(r.draft), photo: L.cards[i].photoUrl })),
      choices: all,
      combined: summary(L, raw, groups, [...new Set([...(await localListsOf(env.DB, ids)).values()].flat())]),
    });
  }

  // Everyone as you saw them, here…
  const seen = (body.etags && typeof body.etags === 'object' ? body.etags : {}) as Record<string, unknown>;
  const stale = () => new HttpError(409, 'Someone here changed since you started merging. Look it over again.', 'conflict');
  if (L.rows.some((r) => seen[r.id] !== r.etag)) throw stale();
  const ctx: ProviderCtx = { env, db: env.DB, account: L.account };
  const real = L.rows.filter((r) => !r.draft);
  // …and in Google.
  if (real.length) {
    const fresh = new Map((await L.p.getMany(ctx, real.map((r) => r.provider_contact_id))).map((pc) => [pc.providerContactId, pc]));
    const changed = real.filter((r) => fresh.get(r.provider_contact_id)?.etag !== r.etag);
    if (changed.length) {
      for (const r of changed) {
        const pc = fresh.get(r.provider_contact_id);
        if (pc) await saveFromProvider(env.DB, r, pc, L.account.provider);
      }
      throw stale();
    }
    // The rest of what Google has on them (custom fields, chat handles…), which sync doesn’t
    // fetch. If it can’t be had, stop here, before anything changes.
    const whole = await L.p.withUnsynced(ctx, real.map(cached));
    real.forEach((r, n) => (L.raws[L.rows.indexOf(r)] = whole[n]));
  }

  const picks = picksFrom(body.picks, all);
  const { raw, order } = mergedRaw(L, picks);
  const survivor = L.rows[L.keep];
  const others = order.slice(1).map((i) => L.rows[i]);
  const t = now();

  // 1. Keep a copy of everyone being folded in, whole, before anything changes.
  for (const r of others) {
    let person: unknown = JSON.parse(r.data_json ?? '{}');
    let photo: string | null = null;
    if (!r.draft) {
      try {
        ({ raw: person, photo } = await L.p.snapshot(ctx, r.provider_contact_id));
      } catch (e) {
        console.warn('merge snapshot failed, keeping the cached copy', r.id, e);
      }
    }
    await env.DB
      .prepare(
        `INSERT INTO archives (contact_id, user_id, person_json, groups_json, photo, archived_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(contact_id) DO UPDATE SET person_json = excluded.person_json, groups_json = excluded.groups_json,
           photo = excluded.photo, archived_at = excluded.archived_at`,
      )
      .bind(r.id, user.id, JSON.stringify(person), JSON.stringify(L.p.toCard(person).groups), photo, t)
      .run();
  }

  // 2. The survivor gets everything.
  const photoFrom = picks.photo ?? order.find((i) => L.cards[i].photoUrl) ?? L.keep;
  let saved: ContactRow;
  let beforePhoto: string | null = null;
  let photoChanged = false;
  const addedLists: string[] = [];
  const lists = [...new Set(L.cards.flatMap((c) => c.groups))];
  const known = new Set(groups.map((g) => g.id));
  if (survivor.draft) {
    let next = L.p.setDraftGroups(raw, lists.filter((g) => known.has(g)));
    if (photoFrom !== L.keep) {
      const ph = await L.p.photo(L.raws[photoFrom], 720).catch(() => null);
      if (ph) next = L.p.setDraftPhoto(next, ph.base64);
    }
    saved = await saveDraft(env.DB, survivor, next, L.account.provider);
  } else {
    let pc = await L.p.writeMerged(ctx, { ...cached(survivor), raw: L.raws[L.keep] }, raw);
    if (photoFrom !== L.keep) {
      try {
        const ph = await L.p.photo(L.raws[photoFrom], 720);
        if (ph) {
          // The photo it had, so undoing the merge can put it back.
          if (L.cards[L.keep].photoUrl) beforePhoto = (await L.p.photo(L.raws[L.keep], 720))?.base64 ?? null;
          pc = await L.p.setPhoto(ctx, { providerContactId: pc.providerContactId, etag: pc.etag, raw: pc.raw }, ph.base64);
          photoChanged = true;
        }
      } catch (e) {
        console.warn('merge photo failed', e);
      }
    }
    // Their lists too (Google keeps lists apart from the contact’s own fields).
    const mine = new Set(L.cards[L.keep].groups);
    for (const g of lists) {
      if (mine.has(g) || !known.has(g)) continue;
      try {
        await L.p.modifyGroup(ctx, g, [survivor.provider_contact_id], []);
        addedLists.push(g);
      } catch (e) {
        console.warn('merge list failed', g, e);
      }
    }
    saved = await saveFromProvider(env.DB, survivor, await L.p.get(ctx, survivor.provider_contact_id), L.account.provider);
  }

  // 3. The others go from Google, if they’re still as they were.
  const gone: string[] = others.filter((r) => r.draft).map((r) => r.id);
  const left: string[] = [];
  const toDelete = others.filter((r) => !r.draft);
  if (toDelete.length) {
    const res = await L.p.deleteContacts(ctx, toDelete.map(cached));
    const done = new Set([...res.deleted, ...res.gone]);
    for (const r of toDelete) (done.has(r.provider_contact_id) ? gone : left).push(r.id);
  }

  // 4. And in Ligatures, everything of theirs moves to the survivor.
  if (gone.length) {
    // What’s about to move, so undoing the merge can move it back.
    const record = await beforeLocal(env.DB, user.id, survivor.id, gone);
    const stmts = mergeLocalData(env.DB, user.id, gone.map((id) => ({ id, into: survivor.id })), t);
    // Your fields where they differed: the value you chose.
    for (const [key, i] of Object.entries(picks)) {
      if (!key.startsWith('f:') || i < 0) continue;
      const fieldId = key.slice(2);
      const value = L.fields.get(L.rows[i].id)![fieldId];
      if (value === undefined) continue;
      stmts.push(
        env.DB
          .prepare(
            `INSERT INTO field_values (contact_id, field_id, user_id, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(contact_id, field_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .bind(survivor.id, fieldId, user.id, value, t),
      );
    }
    await env.DB.batch(stmts);
    const after = await env.DB.prepare('SELECT field_id, value FROM field_values WHERE contact_id = ?1').bind(survivor.id).all<{ field_id: string; value: string }>();
    const said = await env.DB.prepare('SELECT updated_at FROM pronunciations WHERE contact_id = ?1').bind(survivor.id).first<{ updated_at: number }>();
    await env.DB
      .prepare(
        `INSERT INTO merges (id, user_id, contact_id, merged_json, before_json, before_photo, after_etag, undo_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        survivor.id,
        JSON.stringify(gone.map((id) => ({ id, name: nameOf(L.cards[ids.indexOf(id)]), draft: Boolean(L.rows[ids.indexOf(id)].draft) }))),
        JSON.stringify(L.raws[L.keep]),
        beforePhoto,
        saved.etag,
        JSON.stringify({
          ...record,
          fieldsAfter: Object.fromEntries(after.results.map((v) => [v.field_id, v.value])),
          pronunciationAfter: record.hadPronunciation ? null : said?.updated_at ?? null,
          addedLists,
          photoChanged,
          complete: true,
        }),
        t,
      )
      .run();
  }
  try {
    await rememberMentions(env.DB, user.id, survivor.id, [{ source: NOTES, text: L.p.toCard(JSON.parse(saved.data_json ?? '{}')).notes }]);
  } catch (e) {
    console.warn('merge mentions failed', e);
  }

  return json({ id: survivor.id, merged: gone, changed: left });
};
