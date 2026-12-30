import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

// POST /api/chats/send  { contactId, requestId, target, text } → { status: 'sent' | 'sending' }
// `target` is one of the targets history gave. The Mac checks that it still belongs to this
// contact, and sends each requestId at most once.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!text) throw new HttpError(400, 'Write a message.');
  if (text.length > 10_000) throw new HttpError(400, 'That message is too long.');
  if (typeof b.requestId !== 'string' || !/^[\w-]{8,64}$/.test(b.requestId)) throw new HttpError(400, 'Bad request.');
  if (typeof b.target !== 'string' || !b.target || b.target.length > 1000) throw new HttpError(400, 'Choose where to send it.');
  const who = await reachable(env, user, String(b.contactId ?? ''));
  return json(await askMac(env, user.id, 'send', { ...who, requestId: b.requestId, target: b.target, text }));
};
