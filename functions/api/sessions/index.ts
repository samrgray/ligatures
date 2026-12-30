import type { Data, Env } from '../../../lib/types';
import { json, now } from '../../../lib/http';
import { requireUser, sessionId } from '../../../lib/session';

// GET /api/sessions → { sessions: [{ id, device, signedInAt, lastUsedAt, current }] }, this one first.
// The ID is the start of a hash, so it can’t be used to sign in. lastUsedAt is good to the hour.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const mine = await sessionId(request);
  const { results } = await env.DB
    .prepare('SELECT id, device, created_at, last_seen_at FROM sessions WHERE user_id = ?1 AND expires_at > ?2 ORDER BY COALESCE(last_seen_at, created_at) DESC')
    .bind(user.id, now())
    .all<{ id: string; device: string | null; created_at: number; last_seen_at: number | null }>();
  const sessions = results.map((s) => ({
    id: s.id.slice(0, 24),
    device: s.device ?? 'Unknown device',
    signedInAt: s.created_at,
    lastUsedAt: s.last_seen_at ?? s.created_at,
    current: s.id === mine,
  }));
  return json({ sessions: sessions.sort((a, b) => Number(b.current) - Number(a.current)) });
};
