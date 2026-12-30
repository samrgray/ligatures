import type { Data, Env } from '../../../lib/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser, sessionId } from '../../../lib/session';

export const cleanToken = (v: unknown) => {
  const token = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{32,200}$/.test(token)) throw new HttpError(400, 'Not a device token.');
  return token;
};

// POST /api/devices  { token, env: 'production' | 'development' } → this phone gets reminders as pushes.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ token?: unknown; env?: unknown }>(request);
  const token = cleanToken(body.token);
  const apnsEnv = body.env === 'development' ? 'development' : 'production';
  const t = now();
  await env.DB
    .prepare(
      `INSERT INTO devices (token, user_id, env, created_at, updated_at, session_id) VALUES (?1, ?2, ?3, ?4, ?4, ?5)
       ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, env = excluded.env, updated_at = excluded.updated_at,
         session_id = excluded.session_id`,
    )
    .bind(token, user.id, apnsEnv, t, await sessionId(request))
    .run();
  return json({ ok: true });
};
