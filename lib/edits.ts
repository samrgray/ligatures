import type { ContactRow, UserRow } from './types';
import type { Provider } from './providers/types';
import { now } from './http';
import { photoKey } from './photos';

// Undo for edits. Every edit made here (a contact’s own details, their photo, your fields, Log
// Updates) is remembered as just the parts that changed, before and after. Undoing puts a part
// back only if it’s still what the edit made it, so a newer change, here or in the provider,
// is never overwritten (functions/api/contacts/undo.ts).

/** How long an edit can be undone. */
export const KEEP = 30 * 86_400_000;
/** Typing in a field saves every pause; saves this close together are one edit. */
const TYPING = 60_000;
/** The apps save details, then the photo, as two requests. Together they’re one edit. */
const SAME_SAVE = 15_000;
/** D1 holds up to 2 MB a row. */
const MAX_PHOTO = 1_500_000;

type Values = Record<string, string>;

export interface EditChanges {
  /** Parts of the contact itself, as the provider holds them. */
  parts: Record<string, { label: string; before: unknown[]; after: unknown[] }>;
  /** Your fields, by ID (“” for empty). */
  fields: Record<string, { before: string; after: string }>;
  /** Which photo the edit put there (“” for none). The one before it is in before_photo. */
  photo?: { after: string };
  /** Sightings Log Updates noted alongside. */
  sightings?: string[];
}

export interface EditRow {
  id: string;
  user_id: string;
  contact_id: string;
  changes_json: string;
  before_photo: string | null;
  created_at: number;
  updated_at: number;
  undone_at: number | null;
}

const raw = (row: ContactRow) => JSON.parse(row.data_json ?? '{}');

export async function photoOf(p: Provider, data: unknown): Promise<string> {
  const url = p.toCard(data).photoUrl;
  return url ? photoKey(url) : '';
}

export async function fieldValues(db: D1Database, contactId: string): Promise<Values> {
  const r = await db.prepare('SELECT field_id, value FROM field_values WHERE contact_id = ?1').bind(contactId).all<{ field_id: string; value: string }>();
  return Object.fromEntries(r.results.map((v) => [v.field_id, v.value]));
}

/** The photo about to be replaced: its image, null if there’s none, or undefined if it can’t be kept. */
export async function photoToKeep(p: Provider, row: ContactRow): Promise<string | null | undefined> {
  if (!p.toCard(raw(row)).photoUrl) return null;
  try {
    const image = (await p.photo(raw(row), 720))?.base64;
    return image && image.length <= MAX_PHOTO ? image : undefined;
  } catch (e) {
    console.warn('photo not kept for undo', e);
    return undefined;
  }
}

/** Edits past the time they can be undone go for good (after an edit, and on every sync). */
export const forgetOldEdits = (db: D1Database, userId: string) =>
  db.prepare('DELETE FROM edits WHERE user_id = ?1 AND updated_at < ?2').bind(userId, now() - KEEP);

/** And what moving to another account changed (lib/move.ts), kept as long. */
export const forgetOldMoves = (db: D1Database, userId: string) =>
  db.prepare('DELETE FROM move_changes WHERE user_id = ?1 AND created_at < ?2').bind(userId, now() - KEEP);

/** Remember an edit that was just saved. Never fails the save: at worst, that edit can’t be undone. */
export async function recordEdit(
  db: D1Database,
  p: Provider,
  user: UserRow,
  edit: {
    before: ContactRow;
    after: ContactRow;
    fields?: { before: Values; after: Values };
    /** From photoToKeep, when the photo changed. */
    photo?: string | null;
    sightings?: string[];
    /** Always an edit of its own. */
    alone?: boolean;
  },
): Promise<void> {
  try {
    const t = now();
    const c: EditChanges = { parts: {}, fields: {} };
    if (edit.before !== edit.after) {
      for (const { key, ...x } of p.changes(raw(edit.before), raw(edit.after))) c.parts[key] = x;
    }
    if (edit.fields) {
      const { before, after } = edit.fields;
      for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if ((before[id] ?? '') !== (after[id] ?? '')) c.fields[id] = { before: before[id] ?? '', after: after[id] ?? '' };
      }
    }
    if (edit.photo !== undefined) c.photo = { after: await photoOf(p, raw(edit.after)) };
    if (edit.sightings?.length) c.sightings = edit.sightings;
    const partKeys = Object.keys(c.parts);
    const fieldIds = Object.keys(c.fields);
    if (!partKeys.length && !fieldIds.length && !c.photo && !c.sightings) return;

    const last = edit.alone
      ? null
      : await db
          .prepare('SELECT * FROM edits WHERE contact_id = ?1 ORDER BY updated_at DESC, created_at DESC LIMIT 1')
          .bind(edit.after.id)
          .first<EditRow>();
    if (last && !last.undone_at) {
      const was = JSON.parse(last.changes_json) as EditChanges;
      const only = (x: EditChanges, kind: 'parts' | 'fields') => !x.photo && !x.sightings && !Object.keys(x[kind === 'parts' ? 'fields' : 'parts']).length;
      const typing =
        only(was, 'fields') && only(c, 'fields') && t - last.updated_at < TYPING && fieldIds.every((id) => was.fields[id]?.after === c.fields[id].before);
      const samePhotoSave = c.photo && !partKeys.length && !fieldIds.length && only(was, 'parts') && t - last.updated_at < SAME_SAVE;
      if (typing || samePhotoSave) {
        for (const id of fieldIds) was.fields[id].after = c.fields[id].after;
        if (c.photo) was.photo = c.photo;
        // Typed and then deleted again: nothing left to undo.
        const nothing = !was.photo && !Object.keys(was.parts).length && Object.values(was.fields).every((f) => f.before === f.after);
        await (nothing
          ? db.prepare('DELETE FROM edits WHERE id = ?1').bind(last.id)
          : db
              .prepare('UPDATE edits SET changes_json = ?2, before_photo = COALESCE(?3, before_photo), updated_at = ?4 WHERE id = ?1')
              .bind(last.id, JSON.stringify(was), edit.photo ?? null, t)
        ).run();
        return;
      }
    }
    await db.batch([
      db
        .prepare('INSERT INTO edits (id, user_id, contact_id, changes_json, before_photo, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)')
        .bind(crypto.randomUUID(), user.id, edit.after.id, JSON.stringify(c), edit.photo ?? null, t),
      forgetOldEdits(db, user.id),
    ]);
  } catch (e) {
    console.warn('edit not kept for undo', e);
  }
}

export type PartState = 'undo' | 'back' | 'changed';

/**
 * Where each thing an edit changed stands now: still as the edit left it (`undo`), already back
 * to how it was (`back`), or changed since (`changed`), which undoing leaves alone.
 */
export async function standing(p: Provider, c: EditChanges, data: unknown, fields: Values, fieldIds: { has(id: string): boolean }) {
  const is = (key: string, value: unknown[]) => !p.changes(data, p.withParts(data, { [key]: value })).length;
  const state = (now: boolean, before: boolean): PartState => (now ? 'undo' : before ? 'back' : 'changed');
  const parts = Object.entries(c.parts).map(([key, x]) => ({ key, label: x.label, state: state(is(key, x.after), is(key, x.before)) }));
  const own = Object.entries(c.fields)
    .filter(([id]) => fieldIds.has(id)) // a deleted field takes its values with it
    .map(([id, x]) => ({ id, state: state((fields[id] ?? '') === x.after, (fields[id] ?? '') === x.before) }));
  const photo: PartState | null = c.photo ? ((await photoOf(p, data)) === c.photo.after ? 'undo' : 'changed') : null;
  return { parts, fields: own, photo };
}

/** The latest edit that can still be undone, and the names of what undoing it would put back. */
export async function lastEdit(db: D1Database, p: Provider, row: ContactRow, fields: Values, defs: Map<string, { label: string }>) {
  if (row.archived_at || row.deleted_at) return null;
  const rows = (
    await db
      .prepare('SELECT id, changes_json, updated_at FROM edits WHERE contact_id = ?1 AND undone_at IS NULL AND updated_at > ?2 ORDER BY updated_at DESC, created_at DESC LIMIT 10')
      .bind(row.id, now() - KEEP)
      .all<Pick<EditRow, 'id' | 'changes_json' | 'updated_at'>>()
  ).results;
  for (const e of rows) {
    const s = await standing(p, JSON.parse(e.changes_json), raw(row), fields, defs);
    const what = [
      ...s.parts.filter((x) => x.state === 'undo').map((x) => x.label),
      ...(s.photo === 'undo' ? ['Photo'] : []),
      ...s.fields.filter((x) => x.state === 'undo').map((x) => defs.get(x.id)!.label),
    ];
    if (what.length) return { id: e.id, at: e.updated_at, what };
  }
  return null;
}
