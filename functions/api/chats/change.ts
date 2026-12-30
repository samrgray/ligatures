import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, reachable } from '../../../lib/mac';

const ACTIONS = ['react', 'unreact', 'edit', 'unsend'];

// POST /api/chats/change  { contactId, message, action: 'react' | 'unreact' | 'edit' | 'unsend', emoji?, text? }
// Changes one message in a conversation or group with this contact. The Mac checks that it is, and that
// it’s yours and recent enough to edit or unsend.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  const { message, action } = b;
  if (typeof message !== 'string' || !message || message.length > 1000 || !ACTIONS.includes(action as string)) throw new HttpError(400, 'Bad request.');
  const emoji = typeof b.emoji === 'string' ? b.emoji.trim() : '';
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if ((action === 'react' || action === 'unreact') && (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(emoji) || emoji.length > 30 || /[\p{L}\s]/u.test(emoji))) throw new HttpError(400, 'Pick one emoji.');
  if (action === 'edit' && !text) throw new HttpError(400, 'Write a message.');
  if (text.length > 10_000) throw new HttpError(400, 'That message is too long.');
  const who = await reachable(env, user, String(b.contactId ?? ''));
  return json(await askMac(env, user.id, 'change', { ...who, message, action, emoji, text }));
};
