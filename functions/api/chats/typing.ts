import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

// POST /api/chats/typing  { contactId, target?, on? } → { typing: ['signal' | 'imessage'] }
// Who’s typing to you, for the optional typing extras. With `target`, first shows them whether you are.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  const target = b.target ?? undefined;
  if (target !== undefined && (typeof target !== 'string' || target.length > 1000)) throw new HttpError(400, 'Bad request.');
  return json(await askMac(env, user.id, 'typing', { ...(await reachable(env, user, String(b.contactId ?? ''))), target, on: b.on === true }));
};
