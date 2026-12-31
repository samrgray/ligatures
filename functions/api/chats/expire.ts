import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

const FOUR_WEEKS = 28 * 86_400;

// POST /api/chats/expire  { contactId, chat, seconds } makes new messages in a conversation disappear
// that long after they’re seen, for everyone in it. 0 turns it off.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  if (typeof b.chat !== 'string' || !b.chat || b.chat.length > 1000) throw new HttpError(400, 'Bad request.');
  if (!Number.isInteger(b.seconds) || (b.seconds as number) < 0 || (b.seconds as number) > FOUR_WEEKS) throw new HttpError(400, 'Choose up to four weeks.');
  const who = await reachable(env, user, String(b.contactId ?? ''));
  return json(await askMac(env, user.id, 'expire', { ...who, chat: b.chat, seconds: b.seconds }));
};
