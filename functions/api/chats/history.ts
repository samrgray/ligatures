import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, macFor, reachable } from '../../../lib/mac';

// GET /api/chats/history?contact=ID[&page=…]
//   → { connected, messages: [newest first], groups, targets, services, next }
// Recent Signal, iMessage and text messages with a contact, and the group chats
// they’re in with your latest message in each, live from your Mac. Nothing is stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = new URL(request.url).searchParams;
  const none = { messages: [], groups: [], targets: [], services: [], next: null };
  if (!env.RELAY || !(await macFor(env, user.id))) return json({ connected: false, ...none });
  const who = await reachable(env, user, q.get('contact') ?? '');
  if (!who.phones.length && !who.emails.length) return json({ connected: true, ...none });
  const page = q.get('page');
  if (page && page.length > 8000) throw new HttpError(400, 'Bad page.');
  return json({ connected: true, ...(await askMac<object>(env, user.id, 'history', { ...who, page })) });
};
