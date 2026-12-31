import type { Data, Env } from '../../../lib/types';
import type { ProviderCtx } from '../../../lib/providers/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { cached, loadContact, saveDraft, saveFromProvider } from '../../../lib/contacts';
import { contactPayload, fieldDefsFor } from '../../../lib/payload';
import { fieldValues, standing, type EditChanges, type EditRow } from '../../../lib/edits';
import { NOTES, fieldSource, fixMentions, rememberMentions } from '../../../lib/mentions';
import { deleteOriginal } from '../../../lib/photos';

// POST /api/contacts/undo  { id }  → undo one edit (`id` from the contact’s `lastEdit`), in the
// provider and here. What it changed goes back exactly as it was, except anything changed again
// since, which is left alone and named in `kept`. Lists and reminders aren’t part of an edit.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data, waitUntil }) => {
  const user = requireUser(data.user);
  const db = env.DB;
  const body = await readJson<{ id?: unknown }>(request);
  if (typeof body.id !== 'string') throw new HttpError(400, 'Which edit?');
  const e = await db.prepare('SELECT * FROM edits WHERE id = ?1 AND user_id = ?2').bind(body.id, user.id).first<EditRow>();
  if (!e) throw new HttpError(404, 'That edit is too old to undo.', 'gone');
  if (e.undone_at) throw new HttpError(409, 'That edit has already been undone.', 'gone');
  let { row, account } = await loadContact(db, user, e.contact_id);
  if (row.id !== e.contact_id) throw new HttpError(409, 'This contact has been merged since, so that edit can’t be undone.', 'gone');
  if (row.archived_at) throw new HttpError(409, 'This contact is archived. Restore it to undo edits.', 'archived');
  if (row.deleted_at) throw new HttpError(404, 'This contact no longer exists.', 'gone');

  const p = provider(account.provider);
  const ctx: ProviderCtx = { env, db, account };
  const c = JSON.parse(e.changes_json) as EditChanges;
  const defs = await fieldDefsFor(db, user.id);
  const nameBefore = row.display_name;

  // Start from the provider’s own copy, so nothing newer there is missed.
  const outside = Object.keys(c.parts).length > 0 || Boolean(c.photo);
  if (outside && !row.draft) row = await saveFromProvider(db, row, await p.get(ctx, row.provider_contact_id), account.provider);
  const s = await standing(p, c, JSON.parse(row.data_json ?? '{}'), await fieldValues(db, row.id), defs);
  const all = [
    ...s.parts.map((x) => ({ label: x.label, state: x.state })),
    ...(s.photo ? [{ label: 'Photo', state: s.photo }] : []),
    ...s.fields.map((x) => ({ label: defs.get(x.id)!.label, state: x.state })),
  ];
  const kept = all.filter((x) => x.state === 'changed').map((x) => x.label);
  if (all.length && kept.length === all.length) {
    throw new HttpError(409, 'This was changed again since, so it was left as it is now.', 'changed', { contact: await contactPayload(db, user, row, account) });
  }

  // 1. The contact’s own details, written with the etag just read.
  const parts = Object.fromEntries(s.parts.filter((x) => x.state === 'undo').map((x) => [x.key, c.parts[x.key].before]));
  if (Object.keys(parts).length) {
    const was = JSON.parse(row.data_json ?? '{}');
    const next = p.withParts(was, parts, !row.draft);
    row = row.draft
      ? await saveDraft(db, row, next, account.provider)
      : await saveFromProvider(db, row, await p.writeMerged(ctx, cached(row), next), account.provider);
  }

  // 2. The photo.
  if (s.photo === 'undo') {
    if (row.draft) row = await saveDraft(db, row, p.setDraftPhoto(JSON.parse(row.data_json ?? '{}'), e.before_photo), account.provider);
    else row = await saveFromProvider(db, row, e.before_photo ? await p.setPhoto(ctx, cached(row), e.before_photo) : await p.deletePhoto(ctx, cached(row)), account.provider);
    await deleteOriginal(db, row.id);
  }

  // 3. What’s only in Ligatures. Each value goes back only if it’s still what the edit made it.
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  const texts: { source: string; text: string }[] = [];
  for (const { id, state } of s.fields) {
    if (state !== 'undo') continue;
    const { before, after } = c.fields[id];
    texts.push({ source: fieldSource(id), text: before });
    if (!before) stmts.push(db.prepare('DELETE FROM field_values WHERE contact_id = ?1 AND field_id = ?2 AND value = ?3').bind(row.id, id, after));
    else if (!after) {
      stmts.push(
        db.prepare('INSERT OR IGNORE INTO field_values (contact_id, field_id, user_id, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(row.id, id, user.id, before, t),
      );
    } else {
      stmts.push(
        db.prepare('UPDATE field_values SET value = ?3, updated_at = ?5 WHERE contact_id = ?1 AND field_id = ?2 AND value = ?4').bind(row.id, id, before, after, t),
      );
    }
  }
  for (const id of c.sightings ?? []) stmts.push(db.prepare('DELETE FROM interactions WHERE id = ?1 AND user_id = ?2').bind(id, user.id));
  stmts.push(db.prepare('UPDATE edits SET undone_at = ?2, before_photo = NULL WHERE id = ?1').bind(e.id, t));
  await db.batch(stmts);

  // Who the @-mentions point to, as after any edit.
  const notes = p.toCard(JSON.parse(row.data_json ?? '{}')).notes;
  await rememberMentions(db, user.id, row.id, [...texts, { source: NOTES, text: notes }]).catch((x) => console.warn('mentions not recorded', x));
  if (nameBefore !== row.display_name) waitUntil(fixMentions(env, user).catch((x) => console.warn('mention renames failed', x)));

  return json({ contact: await contactPayload(db, user, row, account), kept });
};
