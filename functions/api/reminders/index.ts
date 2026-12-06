import type { Data, Env } from '../../../lib/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { pushWorking } from '../../../lib/reminder-push';

export interface ReminderRow {
  id: string;
  contact_id: string;
  due_at: number;
  note: string;
  done_at: number | null;
}

export const reminderJson = (r: ReminderRow) => ({ id: r.id, contactId: r.contact_id, at: r.due_at, note: r.note, done: r.done_at != null });

const COLS = 'id, contact_id, due_at, note, done_at';

export function cleanAt(v: unknown): number {
  const at = Number(v);
  if (!Number.isFinite(at) || at < 946684800000 || at > 4102444800000) throw new HttpError(400, 'Pick a date and time for the reminder.');
  return Math.round(at);
}

export const cleanNote = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 2000) : '');

export async function getReminder(env: Env, userId: string, id: string): Promise<ReminderRow> {
  const r = await env.DB.prepare(`SELECT ${COLS} FROM reminders WHERE id = ?1 AND user_id = ?2`).bind(id, userId).first<ReminderRow>();
  if (!r) throw new HttpError(404, 'That reminder is gone.');
  return r;
}

// GET /api/reminders[?device=token] → your reminders: all open ones, and ones done in the last
// 30 days. push: the server is sending them to that phone, so it needn’t schedule its own.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const since = now() - 30 * 86400_000;
  const rows = (
    await env.DB
      .prepare(`SELECT ${COLS} FROM reminders WHERE user_id = ?1 AND (done_at IS NULL OR done_at > ?2) ORDER BY due_at`)
      .bind(user.id, since)
      .all<ReminderRow>()
  ).results;
  const token = new URL(request.url).searchParams.get('device')?.toLowerCase();
  const push =
    !!token &&
    !!(await env.DB.prepare('SELECT 1 FROM devices WHERE token = ?1 AND user_id = ?2').bind(token, user.id).first()) &&
    (await pushWorking(env));
  return json({ reminders: rows.map(reminderJson), push });
};

// POST /api/reminders  { contactId, at, note? }
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ contactId?: unknown; at?: unknown; note?: unknown }>(request);
  const contactId = typeof body.contactId === 'string' ? body.contactId : '';
  const owned = await env.DB.prepare('SELECT 1 FROM contacts WHERE id = ?1 AND user_id = ?2').bind(contactId, user.id).first();
  if (!owned) throw new HttpError(404, 'Contact not found.');
  const t = now();
  const r: ReminderRow = { id: crypto.randomUUID(), contact_id: contactId, due_at: cleanAt(body.at), note: cleanNote(body.note), done_at: null };
  await env.DB
    .prepare('INSERT INTO reminders (id, user_id, contact_id, due_at, note, done_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)')
    .bind(r.id, user.id, r.contact_id, r.due_at, r.note, t)
    .run();
  return json({ reminder: reminderJson(r) }, 201);
};
