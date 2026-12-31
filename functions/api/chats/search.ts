import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, everyone, macFor } from '../../../lib/mac';

// GET /api/chats/search?q=words → { connected, chats: [latest first] }
// Signal, iMessage and text messages with these words, in conversations with anyone in Ligatures, as
// /api/chats/inbox gives them but one for each message. The Mac does the searching.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (q.length < 2 || q.length > 200) throw new HttpError(400, 'Type a word or two.');
  if (!env.RELAY || !(await macFor(env, user.id))) return json({ connected: false, chats: [] });
  const people = (await everyone(env, user.id)).map((c) => [c.id, [...c.phones, ...c.emails]] as const).filter(([, keys]) => keys.length);
  return json({ connected: true, ...(await askMac<object>(env, user.id, 'search', { people, q })) });
};
