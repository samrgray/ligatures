import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { clearedCookie, requireUser } from '../../../lib/session';

// POST /api/sessions/end  { id }         → sign one device out
// POST /api/sessions/end  { all: true }  → sign out everywhere, here too
// Either also stops the phone’s reminder notifications, which carry people’s names.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const db = env.DB;
  const body = await readJson<{ id?: unknown; all?: unknown } | null>(request);

  if (body?.all === true) {
    // Half-finished sign-ins and unused codes go too, or one could be finished afterwards.
    await db.batch(['sessions', 'devices', 'app_codes', 'oauth_states', 'mac_codes'].map((t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?1`).bind(user.id)));
    return json({ ok: true }, 200, { 'set-cookie': clearedCookie(request) });
  }

  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^[0-9a-f]{24}$/.test(id)) throw new HttpError(400, 'Which device?');
  const ended = await db.prepare('DELETE FROM sessions WHERE user_id = ?1 AND substr(id, 1, 24) = ?2 RETURNING id').bind(user.id, id).first<{ id: string }>();
  // Phones registered before sign-ins were tracked have no session; one still signed in registers again.
  if (ended) await db.prepare('DELETE FROM devices WHERE user_id = ?1 AND (session_id = ?2 OR session_id IS NULL)').bind(user.id, ended.id).run();
  return json({ ok: true });
};
