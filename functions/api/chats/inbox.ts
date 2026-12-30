import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, everyone, macFor } from '../../../lib/mac';

// GET /api/chats/inbox[?before=…] → { connected, chats: [latest first], next, from, services }
// Signal, iMessage and text conversations with anyone in Ligatures, live from your Mac. The Mac leaves
// out everyone else. Nothing is stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  if (!env.RELAY || !(await macFor(env, user.id))) return json({ connected: false, chats: [], next: null, from: 0, services: [] });
  const before = new URL(request.url).searchParams.get('before') || undefined;
  if (before && (before.length > 1000 || !/^\d+ ./.test(before))) throw new HttpError(400, 'Bad page.');
  const people = (await everyone(env, user.id)).map((c) => [c.id, [...c.phones, ...c.emails]] as const).filter(([, keys]) => keys.length);
  return json({ connected: true, ...(await askMac<object>(env, user.id, 'inbox', { people, before })) });
};
