// Reading Gmail for a contact’s email history. Everything is fetched live and passed straight
// through: Ligatures keeps no copy of anyone’s mail.

import type { ProviderCtx } from './types';
import { HttpError } from '../http';
import { decodeWords, htmlToText, isEmail, MAX_FILES, parseAddresses, splitQuoted, type Address, type Attachment } from '../email';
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
  /** Names of the files, for older apps. */
  attachments: string[];
  /** The same files, in order: `n` for /messages/attachment is the place in this list. */
  files: { name: string; type: string; size: number }[];
  /** Whether there’s a designed version, at /messages/formatted. */
  formatted: boolean;
  /** Just the Cc line. `to` has both. */
  cc: Address[];
  /** Who a reply goes to. */
  replyTo: Address | null;
  /** Who a reply to everyone goes to. Null if that’s no one else. */
  replyAll: { to: Address[]; cc: Address[] } | null;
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

/** Recent email to or from any contact (`who`: address, as `same` gives it → contact IDs), a page at a time, or with `words` in it. */
export async function recentMail(ctx: ProviderCtx, who: Map<string, string[]>, limit: number, pageToken?: string, words = '') {
  // Brackets and quotes only group words in a search; without them it can’t come out unbalanced.
  const only = words.replace(/[{}()"]/g, ' ').trim();
  const q = new URLSearchParams({ q: `${only || NOT_PEOPLE} -in:drafts -in:chats`, maxResults: String(limit) });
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

function fromBase64url(data: string): Uint8Array {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const partHeader = (p: GmailPart, name: string) => p.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? '';

function decodeBody(part: GmailPart): string {
  if (!part.body?.data) return '';
  const bytes = fromBase64url(part.body.data);
  const charset = /charset\s*=\s*"?([^\s";]+)/i.exec(partHeader(part, 'content-type'))?.[1] ?? 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(charset).decode(bytes);
  } catch {
    text = new TextDecoder().decode(bytes);
  }
  return text;
}

function readParts(root: GmailPart | undefined) {
  let plain = '';
  let html = '';
  const files: GmailPart[] = [];
  const walk = (p: GmailPart) => {
    if (p.filename) files.push(p);
    else if (p.mimeType === 'text/plain') plain += (plain ? '\n\n' : '') + decodeBody(p).slice(0, MAX_BODY);
    else if (p.mimeType === 'text/html') html += decodeBody(p);
    // What’s inside an attached email belongs to it.
    if (!p.filename) for (const c of p.parts ?? []) walk(c);
  };
  if (root) walk(root);
  return { text: plain.trim() ? plain : htmlToText(html.slice(0, MAX_BODY)), html, files };
}

/** Who a reply should go to: whoever wrote it, or for your own email, the contact it was sent to. */
function replyTarget(m: GmailMessage, out: boolean, contactEmails: string[]): Address | null {
  if (!out) return parseAddresses(header(m, 'Reply-To'))[0] ?? parseAddresses(header(m, 'From'))[0] ?? null;
  const to = [...parseAddresses(header(m, 'To')), ...parseAddresses(header(m, 'Cc'))];
  const wanted = new Set(contactEmails.map(same));
  return to.find((a) => wanted.has(same(a.email))) ?? to[0] ?? null;
}

/** Everyone else on it: the To line stays as it was for your own email, and gets the writer for theirs. */
async function replyToAll(ctx: ProviderCtx, m: GmailMessage, out: boolean, one: Address | null): Promise<MailMessage['replyAll']> {
  const to = parseAddresses(header(m, 'To'));
  const cc = parseAddresses(header(m, 'Cc'));
  if (!one || to.length + cc.length < 2) return null;
  // Your own address, so you don’t reply to yourself.
  const seen = new Set<string>();
  if (out) for (const a of parseAddresses(header(m, 'From'))) seen.add(same(a.email));
  const me = await gmail<{ emailAddress?: string }>(ctx, 'profile').catch(() => null);
  if (me?.emailAddress) seen.add(same(me.emailAddress));
  const fresh = (list: Address[]) => list.filter((a) => isEmail(a.email) && !seen.has(same(a.email)) && seen.add(same(a.email)));
  const all = { to: fresh(out ? to : [one, ...to]), cc: fresh(cc) };
  return all.to.length + all.cc.length > 1 && all.to.length ? all : null;
}

async function fetchMail(ctx: ProviderCtx, id: string, contactEmails: string[]): Promise<GmailMessage> {
  const m = await gmail<GmailMessage>(ctx, `messages/${encodeURIComponent(id)}?format=full`);
  const wanted = new Set(contactEmails.map(same));
  if (!everyone(m).some((a) => wanted.has(same(a.email)))) throw new HttpError(404, 'That email isn’t with this contact.');
  return m;
}

/** One email in full. Refused unless it’s to or from one of `contactEmails`. */
export async function readMail(ctx: ProviderCtx, id: string, contactEmails: string[]) {
  const m = await fetchMail(ctx, id, contactEmails);
  const s = summary(ctx, m);
  const { text, html, files } = readParts(m.payload);
  const out = s.direction === 'out';
  const replyTo = replyTarget(m, out, contactEmails);
  const message: MailMessage = {
    ...s,
    ...splitQuoted(text),
    attachments: files.map((p) => p.filename!),
    files: files.map((p) => ({ name: p.filename!, type: p.mimeType ?? '', size: p.body?.size ?? 0 })),
    formatted: Boolean(html.trim()),
    cc: parseAddresses(header(m, 'Cc')).slice(0, 50),
    replyTo,
    replyAll: await replyToAll(ctx, m, out, replyTo),
    url: `https://mail.google.com/mail/#all/${encodeURIComponent(m.threadId)}`,
  };
  return { message, raw: m, messageIdHeader: header(m, 'Message-ID'), references: header(m, 'References') };
}

async function download(ctx: ProviderCtx, m: GmailMessage, p: GmailPart): Promise<Attachment> {
  const data = p.body?.data ?? (p.body?.attachmentId ? (await gmail<{ data?: string }>(ctx, `messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(p.body.attachmentId)}`)).data : '');
  return { name: p.filename || 'file', type: p.mimeType ?? '', bytes: fromBase64url(data ?? '') };
}

/** One of an email’s attachments, by its place in `files`. */
export async function oneFile(ctx: ProviderCtx, id: string, contactEmails: string[], n: number): Promise<Attachment> {
  const m = await fetchMail(ctx, id, contactEmails);
  const p = readParts(m.payload).files[n];
  if (!p) throw new HttpError(404, 'That attachment isn’t there any more.', 'gone');
  return download(ctx, m, p);
}

/** All of them, for forwarding. */
export async function filesIn(ctx: ProviderCtx, m: GmailMessage): Promise<Attachment[]> {
  const { files, html } = readParts(m.payload);
  const inside = insidePictures(m, html);
  // Each is its own request, and Cloudflare’s free plan allows 50 per call.
  if (files.length + inside.length > 30) throw new HttpError(400, 'That email has too many attachments to forward from here. Forward it in Gmail.');
  if ([...files, ...inside.map((x) => x.part)].reduce((n, p) => n + (p.body?.size ?? 0), 0) > MAX_FILES) throw new HttpError(413, 'That email’s attachments are too big to forward from here. Forward it in Gmail.', 'too_big');
  const out: Attachment[] = [];
  for (const p of files) out.push({ ...(await download(ctx, m, p)), cid: inside.find((x) => x.part === p)?.cid });
  for (const x of inside) if (!files.includes(x.part)) out.push({ ...(await download(ctx, m, x.part)), name: 'picture', cid: x.cid });
  return out;
}

/** The original below a forward and what you wrote above it, as Gmail writes it. */
export function forwarded(m: GmailMessage, note: string): { text: string; html?: string } {
  const list = (n: string) => parseAddresses(header(m, n)).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
  const lines = [['From', list('From')], ['Date', decodeWords(header(m, 'Date'))], ['Subject', decodeWords(header(m, 'Subject'))], ['To', list('To')], ['Cc', list('Cc')]];
  const top = ['---------- Forwarded message ---------', ...lines.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`), ''].join('\n');
  const { text, html } = readParts(m.payload);
  return {
    text: `${top}\n${text.replace(/\r\n?/g, '\n').trim()}`,
    // Designed emails keep their design, and their links, which the text loses.
    html: html.trim() && html.length < MAX_HTML ? `${textToHtml(note)}${note ? '<br><br>' : ''}${textToHtml(top)}<br>${html}` : undefined,
  };
}

const textToHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>\n');

/** Pictures sent inside a designed email. */
function insidePictures(m: GmailMessage, html: string): { part: GmailPart; cid: string }[] {
  const out: { part: GmailPart; cid: string }[] = [];
  const walk = (p: GmailPart) => {
    const cid = partHeader(p, 'content-id').replace(/^\s*<|>\s*$/g, '');
    if (cid && /^image\/(png|jpe?g|gif|webp)$/i.test(p.mimeType ?? '') && (p.body?.size ?? 0) < 1_500_000 && html.includes(`cid:${cid}`)) out.push({ part: p, cid });
    for (const c of p.parts ?? []) walk(c);
  };
  if (m.payload) walk(m.payload);
  return out.slice(0, 15);
}

const MAX_HTML = 1_000_000;

/** The designed version, with the pictures sent inside it. The caller makes sure nothing in it runs. */
export async function formattedMail(ctx: ProviderCtx, id: string, contactEmails: string[]): Promise<{ html: string; remote: boolean }> {
  const m = await fetchMail(ctx, id, contactEmails);
  let { html } = readParts(m.payload);
  if (!html.trim()) throw new HttpError(404, 'That email is only text.', 'gone');
  if (html.length > MAX_HTML) throw new HttpError(413, 'That email is too long to show here. Open it in Gmail.', 'too_big');
  for (const { part: p, cid } of insidePictures(m, html)) {
    const { data } = p.body?.data ? p.body : await gmail<{ data?: string }>(ctx, `messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(p.body?.attachmentId ?? '')}`);
    html = html.split(`cid:${cid}`).join(`data:${p.mimeType!.toLowerCase()};base64,${(data ?? '').replace(/-/g, '+').replace(/_/g, '/')}`);
  }
  return { html, remote: /(src|background)\s*=\s*["']?\s*(https?:)?\/\/|url\(\s*["']?\s*(https?:)?\/\//i.test(html) };
}
