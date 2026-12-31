import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { FILE_MAX, fileFromMac, fileToMac, reachable } from '../../../lib/mac';

// GET /api/chats/file?contact=ID&message=ID&n=0 → a voice message, video or other file from one of this
// contact’s conversations or groups. The Mac checks that it is. It passes through and isn’t stored.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = new URL(request.url).searchParams;
  const message = q.get('message') ?? '';
  const n = Number(q.get('n') ?? 0);
  if (!message || message.length > 1000 || !Number.isInteger(n) || n < 0 || n > 50) throw new HttpError(400, 'Which file?');
  return fileFromMac(env, user.id, 'file', { ...(await reachable(env, user, q.get('contact') ?? '')), message, n });
};

// POST /api/chats/file?name=…[&voice=1&duration=SECONDS] (the file itself) → { photo }: pass that to
// /api/chats/send, as `photo`, within 15 minutes.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const type = request.headers.get('content-type') ?? '';
  const q = new URL(request.url).searchParams;
  const size = Number(request.headers.get('content-length'));
  if (!request.body || !size) throw new HttpError(400, 'That file is empty.');
  if (size > FILE_MAX) throw new HttpError(413, 'That’s too big to send from here. The most is 40 MB.', 'too_big');
  const duration = Number(q.get('duration'));
  return json(await fileToMac(env, user.id, request.body, /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream', {
    name: (q.get('name') ?? '').replace(/[\x00-\x1f/\\:]/g, '_').slice(0, 200),
    ...(q.get('voice') === '1' ? { voice: true, duration: duration > 0 && duration < 3600 ? duration : undefined } : {}),
  }));
};
