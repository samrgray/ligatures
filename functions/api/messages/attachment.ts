import type { Data, Env } from '../../../lib/types';
import { HttpError } from '../../../lib/http';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { mailWith, messageId } from '../../../lib/mail';
import { oneFile } from '../../../lib/providers/gmail';

// GET /api/messages/attachment?contact=ID&account=ID&message=ID&n=0 → the file, straight from Gmail.
// It passes through and isn’t stored. Always a download: it never opens as part of Ligatures.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const q = new URL(request.url).searchParams;
  const id = messageId(q.get('message'));
  const n = Number(q.get('n') ?? 0);
  if (!Number.isInteger(n) || n < 0 || n > 200) throw new HttpError(400, 'Which attachment?');
  const { account, emails } = await mailWith(env, user, q.get('contact') ?? '', q.get('account') ?? '');
  const f = await oneFile({ env, db: env.DB, account }, id, emails, n);
  return new Response(f.bytes, {
    headers: {
      'content-type': /^[\w.+-]+\/[\w.+-]+$/.test(f.type) ? f.type : 'application/octet-stream',
      'content-disposition': `attachment; filename="${f.name.replace(/[^\x20-\x7e]|["\\/]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
};
