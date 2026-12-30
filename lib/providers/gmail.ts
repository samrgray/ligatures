// Reading Gmail for a contact’s email history. Everything is fetched live and passed straight
// through: Ligatures keeps no copy of anyone’s mail.

import type { ProviderCtx } from './types';
import { HttpError } from '../http';
import { decodeWords, htmlToText, parseAddresses, splitQuoted, type Address } from '../email';
import { GoogleApiError, request, urls } from './google';

export interface MailSummary {
  id: string;
  threadId: string;
  accountId: string;
  channel: 'email';
  /** in: they wrote it. out: you did. */
  direction: 'in' | 'out';
  from: Address;
  to: Address[];
  subject: string;
  snippet: string;
  at: number;
  unread: boolean;
}

export interface MailMessage extends MailSummary {
  text: string;
  /** Earlier messages quoted below the text. */
  quoted: string;
  attachments: string[];
  /** Who a reply goes to. */
  replyTo: Address | null;
  /** Opens it in Gmail. */
  url: string;
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}
interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

const MAX_ADDRESSES = 20;
const MAX_BODY = 200_000;

async function gmail<T>(ctx: ProviderCtx, path: string): Promise<T> {
  try {
    return await request<T>(ctx, `${urls(ctx.env).gmail}/gmail/v1/users/me/${path}`);
  } catch (e) {
    if (!(e instanceof GoogleApiError)) throw e;
    if (e.status === 403 && /insufficient|scope/i.test(e.message + e.reason)) {
      throw new HttpError(403, 'Ligatures doesn’t have permission to see this Gmail account. Connect Gmail again.', 'gmail_read_scope');
    }
    if (e.status === 404) throw new HttpError(404, 'That email is no longer in Gmail.', 'gone');
    if (e.status === 429 || (e.status === 403 && /rate|quota/i.test(e.message + e.reason))) {
      throw new HttpError(429, 'Gmail is limiting requests. Try again in a minute.', 'rate_limited');
    }
    throw new HttpError(502, `Gmail error: ${e.message}`);
  }
}

const header = (m: GmailMessage, name: string) =>
  m.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value ?? '';

/** Gmail ignores dots in its own addresses, so two spellings can be one person. */
export function same(address: string): string {
  const a = address.trim().toLowerCase();
  const [user, domain = ''] = a.split('@');
  return domain === 'gmail.com' || domain === 'googlemail.com' ? `${user.replace(/\./g, '')}@gmail.com` : a;
}

function everyone(m: GmailMessage): Address[] {
  return ['From', 'To', 'Cc', 'Bcc'].flatMap((n) => parseAddresses(header(m, n)));
}

const decodeEntities = (s: string) => htmlToText(s).trim();

function summary(ctx: ProviderCtx, m: GmailMessage): MailSummary {
  const labels = m.labelIds ?? [];
  return {
    id: m.id,
    threadId: m.threadId,
    accountId: ctx.account.id,
    channel: 'email',
    direction: labels.includes('SENT') ? 'out' : 'in',
    from: parseAddresses(header(m, 'From'))[0] ?? { name: '', email: '' },
    to: [...parseAddresses(header(m, 'To')), ...parseAddresses(header(m, 'Cc'))].slice(0, 50),
    subject: decodeWords(header(m, 'Subject')).trim(),
    snippet: decodeEntities(m.snippet ?? ''),
    at: Number(m.internalDate) || 0,
    unread: labels.includes('UNREAD'),
  };
}

/** Email to or from any of these addresses, newest first, a page at a time. */
export async function listMail(ctx: ProviderCtx, emails: string[], limit: number, pageToken?: string): Promise<{ messages: MailSummary[]; next: string | null }> {
  // Only plain addresses go into the search, so nothing in a contact can change what it means.
  const plain = emails.filter((e) => /^[^\s{}()"':]+@[^\s{}()"':]+$/.test(e)).slice(0, MAX_ADDRESSES);
  if (!plain.length) return { messages: [], next: null };
  const any = plain.flatMap((e) => [`from:${e}`, `to:${e}`, `cc:${e}`, `bcc:${e}`]).join(' ');
  const q = new URLSearchParams({ q: `{${any}} -in:drafts -in:chats`, maxResults: String(limit) });
  if (pageToken) q.set('pageToken', pageToken);
  const list = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(ctx, `messages?${q}`);

  const headers = ['From', 'To', 'Cc', 'Bcc', 'Subject'].map((n) => `metadataHeaders=${n}`).join('&');
  const found = await Promise.all(
    (list.messages ?? []).map((m) =>
      gmail<GmailMessage>(ctx, `messages/${encodeURIComponent(m.id)}?format=metadata&${headers}`).catch((e) => {
        if (e instanceof HttpError && e.code === 'gone') return null; // deleted since the search
        throw e;
      }),
    ),
  );
  // Gmail matches parts of addresses too (“ann@x.com” finds “jo.ann@x.com”), so check each one.
  const wanted = new Set(plain.map(same));
  const messages = found
    .filter((m): m is GmailMessage => Boolean(m) && everyone(m!).some((a) => wanted.has(same(a.email))))
    .map((m) => summary(ctx, m));
  return { messages, next: list.nextPageToken ?? null };
}

// Newsletters, receipts and the like, which would crowd out people.
const NOT_PEOPLE = ['promotions', 'social', 'updates', 'forums'].map((c) => `-category:${c}`).join(' ');

/** Recent email to or from any contact (`who`: address, as `same` gives it → contact IDs), a page at a time. */
export async function recentMail(ctx: ProviderCtx, who: Map<string, string[]>, limit: number, pageToken?: string) {
  const q = new URLSearchParams({ q: `-in:drafts -in:chats ${NOT_PEOPLE}`, maxResults: String(limit) });
  if (pageToken) q.set('pageToken', pageToken);
  const list = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(ctx, `messages?${q}`);
  const headers = ['From', 'To', 'Cc', 'Bcc', 'Subject'].map((n) => `metadataHeaders=${n}`).join('&');
  const found = await Promise.all(
    (list.messages ?? []).map((m) =>
      gmail<GmailMessage>(ctx, `messages/${encodeURIComponent(m.id)}?format=metadata&${headers}`).catch((e) => {
        if (e instanceof HttpError && e.code === 'gone') return null;
        throw e;
      }),
    ),
  );
  const mail = found.filter((m): m is GmailMessage => Boolean(m));
  return {
    messages: mail
      .map((m) => ({ ...summary(ctx, m), contacts: [...new Set(everyone(m).flatMap((a) => who.get(same(a.email)) ?? []))] }))
      .filter((m) => m.contacts.length),
    next: list.nextPageToken ?? null,
    // How far back this page reached, whether or not it found anyone.
    from: Math.min(...mail.map((m) => Number(m.internalDate) || 0)),
  };
}

function decodeBody(part: GmailPart): string {
  const data = part.body?.data;
  if (!data) return '';
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const type = part.headers?.find((x) => x.name.toLowerCase() === 'content-type')?.value ?? '';
  const charset = /charset\s*=\s*"?([^\s";]+)/i.exec(type)?.[1] ?? 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(charset).decode(bytes);
  } catch {
    text = new TextDecoder().decode(bytes);
  }
  return text.slice(0, MAX_BODY);
}

function readParts(root: GmailPart | undefined) {
  let plain = '';
  let html = '';
  const attachments: string[] = [];
  const walk = (p: GmailPart) => {
    if (p.filename) attachments.push(p.filename);
    else if (p.mimeType === 'text/plain') plain += (plain ? '\n\n' : '') + decodeBody(p);
    else if (p.mimeType === 'text/html') html += decodeBody(p);
    for (const c of p.parts ?? []) walk(c);
  };
  if (root) walk(root);
  return { text: plain.trim() ? plain : htmlToText(html), attachments };
}

/** Who a reply should go to: whoever wrote it, or for your own email, the contact it was sent to. */
function replyTarget(m: GmailMessage, out: boolean, contactEmails: string[]): Address | null {
  if (!out) return parseAddresses(header(m, 'Reply-To'))[0] ?? parseAddresses(header(m, 'From'))[0] ?? null;
  const to = [...parseAddresses(header(m, 'To')), ...parseAddresses(header(m, 'Cc'))];
  const wanted = new Set(contactEmails.map(same));
  return to.find((a) => wanted.has(same(a.email))) ?? to[0] ?? null;
}

/** One email in full. Refused unless it’s to or from one of `contactEmails`. */
export async function readMail(ctx: ProviderCtx, id: string, contactEmails: string[]) {
  const m = await gmail<GmailMessage>(ctx, `messages/${encodeURIComponent(id)}?format=full`);
  const wanted = new Set(contactEmails.map(same));
  if (!everyone(m).some((a) => wanted.has(same(a.email)))) throw new HttpError(404, 'That email isn’t with this contact.');
  const s = summary(ctx, m);
  const { text, attachments } = readParts(m.payload);
  const message: MailMessage = {
    ...s,
    ...splitQuoted(text),
    attachments,
    replyTo: replyTarget(m, s.direction === 'out', contactEmails),
    url: `https://mail.google.com/mail/#all/${encodeURIComponent(m.threadId)}`,
  };
  return { message, messageIdHeader: header(m, 'Message-ID'), references: header(m, 'References') };
}
