import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

// GET /api/chats/group?contact=ID&group=ID[&page=…] → { messages: [newest first], next }
// The latest in a group chat this contact is in, live from your Mac. The Mac checks that they are.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = new URL(request.url).searchParams;
  const group = q.get('group') ?? '';
  if (!group || group.length > 1000) throw new HttpError(400, 'Which group?');
  const page = q.get('page') || undefined;
  if (page && page.length > 1000) throw new HttpError(400, 'Bad page.');
  const who = await reachable(env, user, q.get('contact') ?? '');
  return json(await askMac(env, user.id, 'group', { ...who, group, page }));
};
