import type { Data, Env } from '../../../lib/types';
import { json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { cleanAt, cleanNote, getReminder, reminderJson } from './index';

// PATCH /api/reminders/:id  { at?, note?, done? }
export const onRequestPatch: PagesFunction<Env, 'id', Data> = async ({ request, env, data, params }) => {
  const user = requireUser(data.user);
  const r = await getReminder(env, user.id, String(params.id));
  const body = await readJson<{ at?: unknown; note?: unknown; done?: unknown }>(request);
  const at = r.due_at;
  if (body.at !== undefined) r.due_at = cleanAt(body.at);
  if (body.note !== undefined) r.note = cleanNote(body.note);
  if (body.done !== undefined) r.done_at = body.done ? (r.done_at ?? now()) : null;
  await env.DB
    // A new time means a new notification.
    .prepare(
      `UPDATE reminders SET due_at = ?3, note = ?4, done_at = ?5, updated_at = ?6,
       sent_at = CASE WHEN ?7 THEN NULL ELSE sent_at END WHERE id = ?1 AND user_id = ?2`,
    )
    .bind(r.id, user.id, r.due_at, r.note, r.done_at, now(), r.due_at !== at ? 1 : 0)
    .run();
  return json({ reminder: reminderJson(r) });
};

// DELETE /api/reminders/:id
export const onRequestDelete: PagesFunction<Env, 'id', Data> = async ({ env, data, params }) => {
  const user = requireUser(data.user);
  await env.DB.prepare('DELETE FROM reminders WHERE id = ?1 AND user_id = ?2').bind(String(params.id), user.id).run();
  return json({ ok: true });
};
