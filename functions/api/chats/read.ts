import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

// POST /api/chats/read  { contactId, chat, unread? } marks a conversation read, or unread, on your phone and Mac too.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  if (typeof b.chat !== 'string' || !b.chat || b.chat.length > 1000) throw new HttpError(400, 'Which conversation?');
  return json(await askMac(env, user.id, 'read', { ...(await reachable(env, user, String(b.contactId ?? ''))), chat: b.chat, unread: b.unread === true }));
};
