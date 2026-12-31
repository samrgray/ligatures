import type { Data, Env } from '../../../lib/types';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { mailWith, messageId } from '../../../lib/mail';
import { formattedMail } from '../../../lib/providers/gmail';

// GET /api/messages/formatted?contact=ID&account=ID&message=ID[&images=1] → an email as its sender
// designed it, as a page of its own for a frame. Nothing in it can run, and pictures kept on other
// servers, which tell the sender you’ve opened it, only load with `images`.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const q = new URL(request.url).searchParams;
  const id = messageId(q.get('message'));
  const { account, emails } = await mailWith(env, user, q.get('contact') ?? '', q.get('account') ?? '');
  const { html, remote } = await formattedMail({ env, db: env.DB, account }, id, emails);
  const policy = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:${q.get('images') === '1' ? ' https: http:' : ''}; base-uri 'none'; form-action 'none'`;
  // The policy is in the page too, for the iPhone app, which shows it without these headers.
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><base target="_blank"><style>body{margin:0;padding:12px;background:#fff;color:#222;font:15px/1.45 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Its own origin’s height can be read by the page around it; scripts stay off either way.
      'content-security-policy': `sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'; ${policy}`,
      'x-remote-images': remote ? '1' : '0',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
};
