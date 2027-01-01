import type { AccountRow, ContactRow, Data, Env, Group } from '../../../lib/types';
import type { ProviderCtx } from '../../../lib/providers/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { cached, saveDraft, saveFromProvider } from '../../../lib/contacts';
import { removeLocal } from '../../../lib/lists';
import type { MergeRecord } from './merge';

// POST /api/contacts/unmerge  { id }  → undo a merge made in Ligatures (`id` from the contact’s
// `merge`). The people folded in come back to Google from the copies kept when merging (as new
// Google contacts, on their lists, with their photos), and everything of theirs in Ligatures
// moves back to them. The contact that stayed goes back to how it was before the merge, unless
// it changed since: then it’s left as it is now, and `kept` says so.
// Only a contact’s latest merge can be undone, so merges come apart in the order they were made.

interface MergeRow {
  id: string;
  contact_id: string;
  merged_json: string;
  before_json: string;
  before_photo: string | null;
  after_etag: string | null;
  undo_json: string;
  created_at: number;
}

export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ id?: unknown }>(request);
  if (typeof body.id !== 'string') throw new HttpError(400, 'Which merge?');
  const db = env.DB;
  const m = await db.prepare('SELECT * FROM merges WHERE id = ?1 AND user_id = ?2 AND undone_at IS NULL').bind(body.id, user.id).first<MergeRow>();
  if (!m) throw new HttpError(404, 'That merge has already been undone.');
  const survivor = await db.prepare('SELECT * FROM contacts WHERE id = ?1 AND user_id = ?2').bind(m.contact_id, user.id).first<ContactRow>();
  if (!survivor || survivor.deleted_at || survivor.merged_into || survivor.archived_at) {
    throw new HttpError(409, 'The merged contact is no longer here, so this merge can’t be undone.');
  }
  const later = await db
    .prepare('SELECT 1 FROM merges WHERE contact_id = ?1 AND undone_at IS NULL AND created_at > ?2')
    .bind(m.contact_id, m.created_at)
    .first();
  if (later) throw new HttpError(409, 'Undo the later merge first.');
  const account = await db.prepare('SELECT * FROM accounts WHERE id = ?1 AND user_id = ?2').bind(survivor.account_id, user.id).first<AccountRow>();
  if (!account) throw new HttpError(404, 'Account not found.');
  const p = provider(account.provider);
  const ctx: ProviderCtx = { env, db, account };
  const known = new Set((JSON.parse(account.groups_json ?? '[]') as Group[]).map((g) => g.id));
  const merged = JSON.parse(m.merged_json) as { id: string; name: string; draft: boolean; restored?: boolean }[];
  const rec = JSON.parse(m.undo_json) as MergeRecord;

  // 1. The people folded in come back, one at a time; each is noted as back as soon as it is,
  //    so if something fails partway, trying again doesn’t make a second copy.
  for (const who of merged) {
    if (who.restored) continue;
    const row = await db.prepare('SELECT * FROM contacts WHERE id = ?1 AND user_id = ?2').bind(who.id, user.id).first<ContactRow>();
    const a = await db.prepare('SELECT * FROM archives WHERE contact_id = ?1').bind(who.id).first<{ person_json: string; groups_json: string; photo: string | null }>();
    if (!row || !a) throw new HttpError(409, `The copy of ${who.name || 'someone'} kept when merging is gone, so this merge can’t be undone.`);
    const t = now();
    if (row.draft) {
      await saveDraft(db, row, JSON.parse(a.person_json), account.provider);
    } else {
      const groups = (JSON.parse(a.groups_json) as string[]).filter((g) => known.has(g) && g !== 'contactGroups/myContacts');
      const pc = await p.restore(ctx, JSON.parse(a.person_json), a.photo, row.id, groups);
      await saveFromProvider(db, row, pc, account.provider);
    }
    who.restored = true;
    await db.batch([
      db.prepare('UPDATE contacts SET merged_into = NULL, deleted_at = NULL, updated_at = ?2 WHERE id = ?1').bind(row.id, t),
      db.prepare('DELETE FROM archives WHERE contact_id = ?1').bind(row.id),
      db.prepare('UPDATE merges SET merged_json = ?2 WHERE id = ?1').bind(m.id, JSON.stringify(merged)),
    ]);
  }

  // 2. The contact that stayed goes back to how it was, if nothing changed it since.
  let kept = false;
  const before = JSON.parse(m.before_json);
  if (survivor.draft) {
    if (survivor.etag === m.after_etag) await saveDraft(db, survivor, before, account.provider);
    else kept = true;
  } else {
    const fresh = await p.get(ctx, survivor.provider_contact_id);
    if (fresh.etag !== m.after_etag) {
      kept = true;
      await saveFromProvider(db, survivor, fresh, account.provider);
    } else {
      const current = { providerContactId: fresh.providerContactId, etag: fresh.etag, raw: fresh.raw };
      // Compare every field only if the copy from before has every field: against an older,
      // partial copy, what’s missing would look like something to delete.
      if (rec.complete) [current.raw] = await p.withUnsynced(ctx, [current]);
      let pc = await p.writeMerged(ctx, current, before);
      for (const g of rec.addedLists) {
        try {
          await p.modifyGroup(ctx, g, [], [survivor.provider_contact_id]);
        } catch (e) {
          console.warn('unmerge list failed', g, e);
        }
      }
      if (rec.photoChanged) {
        try {
          const c = cached({ ...survivor, etag: pc.etag, data_json: JSON.stringify(pc.raw) });
          pc = m.before_photo ? await p.setPhoto(ctx, c, m.before_photo) : await p.deletePhoto(ctx, c);
        } catch (e) {
          console.warn('unmerge photo failed', e);
        }
      }
      await saveFromProvider(db, survivor, await p.get(ctx, survivor.provider_contact_id), account.provider);
    }
  }

  // 3. Everything of theirs in Ligatures moves back.
  const s = survivor.id;
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  for (const x of rec.interactions) stmts.push(db.prepare('UPDATE interactions SET contact_id = ?2 WHERE id = ?1 AND contact_id = ?3').bind(x.id, x.contact_id, s));
  for (const x of rec.reminders) stmts.push(db.prepare('UPDATE reminders SET contact_id = ?2, updated_at = ?4 WHERE id = ?1 AND contact_id = ?3').bind(x.id, x.contact_id, s, t));
  for (const x of rec.mentionsHeld) {
    stmts.push(db.prepare('UPDATE OR IGNORE mentions SET contact_id = ?1 WHERE contact_id = ?4 AND source = ?2 AND name = ?3').bind(x.contact_id, x.source, x.name, s));
  }
  for (const x of rec.mentionsOf) {
    stmts.push(
      db.prepare('UPDATE mentions SET target_id = ?4 WHERE contact_id = ?1 AND source = ?2 AND name = ?3 AND target_id = ?5').bind(x.contact_id, x.source, x.name, x.target_id, s),
    );
  }
  // Relationships as they were: moved back, and any the merge removed (as repeats) put back.
  for (const r of rec.relationships) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO relationships (id, user_id, a_id, b_id, kind, label, combined, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ?3) AND EXISTS (SELECT 1 FROM contacts WHERE id = ?4)
           ON CONFLICT(id) DO UPDATE SET a_id = excluded.a_id, b_id = excluded.b_id`,
        )
        .bind(r.id, user.id, r.a_id, r.b_id, r.kind, r.label ?? null, r.combined ?? 0, r.created_at, r.updated_at),
    );
  }
  // Your fields on the contact that stayed: back to what they were, unless changed since.
  for (const fieldId of new Set([...Object.keys(rec.fieldsBefore), ...Object.keys(rec.fieldsAfter)])) {
    const was = rec.fieldsBefore[fieldId];
    const after = rec.fieldsAfter[fieldId];
    if (was === after) continue;
    stmts.push(
      was === undefined
        ? db.prepare('DELETE FROM field_values WHERE contact_id = ?1 AND field_id = ?2 AND value = ?3').bind(s, fieldId, after ?? '')
        : db.prepare('UPDATE field_values SET value = ?3, updated_at = ?5 WHERE contact_id = ?1 AND field_id = ?2 AND value = ?4').bind(s, fieldId, was, after ?? '', t),
    );
  }
  // Lists that don’t sync, which it joined in the merge.
  for (const list of rec.localJoined ?? []) stmts.push(removeLocal(db, list, [s]));
  // A recording of their name that came with the merge.
  if (rec.pronunciationAfter) {
    stmts.push(db.prepare('DELETE FROM pronunciations WHERE contact_id = ?1 AND updated_at = ?2').bind(s, rec.pronunciationAfter));
  }
  stmts.push(db.prepare('UPDATE merges SET undone_at = ?2 WHERE id = ?1').bind(m.id, t));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));

  return json({ id: survivor.id, restored: merged.map((x) => x.id), kept });
};
