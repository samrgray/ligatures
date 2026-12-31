import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireFeature } from '../../../lib/features';
import { requireUser } from '../../../lib/session';
import { canSendEmail, sendGmail } from '../../../lib/providers/google';
import { filesIn, forwarded, readMail } from '../../../lib/providers/gmail';
import { mailWith, messageId } from '../../../lib/mail';
import { checkFiles, mimeText, readCompose, readRecipients } from '../../../lib/email';

// GET /api/messages/thread?contact=ID&account=ID&message=ID → one email in full
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const q = new URL(request.url).searchParams;
  const id = messageId(q.get('message'));
  const { account, emails } = await mailWith(env, user, q.get('contact') ?? '', q.get('account') ?? '');
  const { message } = await readMail({ env, db: env.DB, account }, id, emails);
  return json(message);
};

// POST /api/messages/thread  { contactId, accountId, messageId, to, cc, bcc: [{ name, email }], body, forward? }
//   → a reply in the same thread, or a forward with the original and its attachments.
// It goes to exactly the people sent here, which are the ones on screen. Attachments: send a form with
// that as `data`, and each file as `file`. Older apps send one address as `to`; if that’s not who the
// reply would go to, nothing is sent.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  requireFeature(env, 'gmail');
  const { b, files } = await readCompose(request);
  const id = messageId(b.messageId);
  const forward = b.forward === true;
  const text = typeof b.body === 'string' ? b.body.slice(0, 50_000) : '';
  if (!text.trim() && !files.length && !forward) throw new HttpError(400, 'Write a message.');
  const people = Array.isArray(b.to) ? readRecipients(b) : null;
  if (forward && !people) throw new HttpError(400, 'Add someone to send it to.');
  const { account, emails } = await mailWith(env, user, String(b.contactId ?? ''), String(b.accountId ?? ''));
  if (!canSendEmail(account)) {
    throw new HttpError(403, 'Ligatures doesn’t have permission to send email from this account yet. Connect Gmail and try again.', 'gmail_scope');
  }
  const ctx = { env, db: env.DB, account };
  const { message, raw, messageIdHeader, references } = await readMail(ctx, id, emails);
  if (forward) {
    const all = [...files, ...(await filesIn(ctx, raw))];
    checkFiles(all);
    const original = forwarded(raw, text.trimEnd());
    const subject = /^fwd?:/i.test(message.subject) ? message.subject : `Fwd: ${message.subject}`.trim();
    const sent = await sendGmail(ctx, mimeText({ ...people!, subject, body: [text.trimEnd(), original.text].filter(Boolean).join('\n\n'), html: original.html, files: all }));
    return json({ ok: true, messageId: sent.id });
  }
  if (!people) {
    if (!message.replyTo) throw new HttpError(400, 'This email has no address to reply to.');
    if (String(b.to ?? '').toLowerCase() !== message.replyTo.email.toLowerCase()) {
      throw new HttpError(409, 'Who this reply goes to has changed. Open the email again and check.', 'conflict');
    }
  }
  const subject = /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`.trim();
  const sent = await sendGmail(ctx, mimeText({ ...(people ?? { to: [message.replyTo!] }), subject, body: text, files, inReplyTo: messageIdHeader, references }), message.threadId);
  return json({ ok: true, messageId: sent.id });
};
