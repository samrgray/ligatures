import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { fileFromMac, fileToMac, PHOTO_TYPES, reachable } from '../../../lib/mac';

const MAX = 8 * 1024 * 1024;

// GET /api/chats/photo?contact=ID&message=ID&n=0 → a photo from one of this contact’s conversations
// or groups. The Mac checks that it is. It passes through and isn’t stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = new URL(request.url).searchParams;
  const message = q.get('message') ?? '';
  const n = Number(q.get('n') ?? 0);
  if (!message || message.length > 1000 || !Number.isInteger(n) || n < 0 || n > 50) throw new HttpError(400, 'Which photo?');
  return fileFromMac(env, user.id, 'photo', { ...(await reachable(env, user, q.get('contact') ?? '')), message, n });
};

// POST /api/chats/photo (the image itself) → { photo }: pass that to /api/chats/send within 15 minutes.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const type = request.headers.get('content-type') ?? '';
  if (!PHOTO_TYPES.includes(type)) throw new HttpError(415, 'Send a JPEG, PNG, GIF or WebP photo.', 'bad_type');
  const size = Number(request.headers.get('content-length'));
  if (!request.body || !size) throw new HttpError(400, 'No photo.');
  if (size > MAX) throw new HttpError(413, 'That photo is too big to send.', 'too_big');
  return json(await fileToMac(env, user.id, request.body, type));
};
