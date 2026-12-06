import type { Data, Env } from '../../../lib/types';
import { json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { cleanToken } from './index';

// DELETE /api/devices/:token → stop sending pushes to this phone (on sign-out).
export const onRequestDelete: PagesFunction<Env, 'token', Data> = async ({ env, data, params }) => {
  const user = requireUser(data.user);
  await env.DB.prepare('DELETE FROM devices WHERE token = ?1 AND user_id = ?2').bind(cleanToken(params.token), user.id).run();
  return json({ ok: true });
};
