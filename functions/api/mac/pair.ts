import type { Data, Env } from '../../../lib/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { randomToken, sha256Hex } from '../../../lib/crypto';
import { relay } from '../../../lib/mac';

// POST /api/mac/pair  { code, name } → { token }. Called by the installer on the Mac, which has no
// session: the one-time code says whose Mac it is. Replaces any Mac connected before.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env }) => {
  const b = await readJson<{ code?: unknown; name?: unknown }>(request);
  const code = typeof b.code === 'string' ? b.code : '';
  const used = await env.DB
    .prepare('DELETE FROM mac_codes WHERE code_hash = ?1 AND expires_at > ?2 RETURNING user_id')
    .bind(await sha256Hex(code), now())
    .first<{ user_id: string }>();
  if (!used) throw new HttpError(403, 'That code has expired or was already used. Get a new one in Ligatures.', 'bad_code');
  const token = randomToken();
  const name = (typeof b.name === 'string' ? b.name.trim().slice(0, 80) : '') || 'Mac';
  await env.DB
    .prepare(
      `INSERT INTO macs (user_id, token_hash, name, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, name = excluded.name, created_at = excluded.created_at`,
    )
    .bind(used.user_id, await sha256Hex(token), name, now())
    .run();
  await relay(env, used.user_id).fetch('https://relay/disconnect', { method: 'POST' });
  return json({ token });
};
