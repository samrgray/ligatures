// Builds a plain-text email, with any attachments, as an RFC 2822 message for the Gmail API.
// Everything non-ASCII (curly quotes, accents, emoji) is UTF-8: headers as RFC 2047
// encoded-words, the body as base64.

import { HttpError, readJson } from './http';

export interface Address {
  name: string;
  email: string;
}

const utf8 = new TextEncoder();
const ASCII = /^[\x20-\x7e]*$/;
const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/;

export function isEmail(s: string): boolean {
  return EMAIL.test(s) && s.length <= 254;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** One line: no CR/LF, so nothing can be smuggled into another header. */
function oneLine(s: string): string {
  return s.replace(/[\r\n\t]+/g, ' ').trim();
}

/** RFC 2047 encoded-words, each at most 75 characters, split on whole characters. */
function encodeWords(s: string, joiner: string): string {
  if (ASCII.test(s)) return s;
  const words: string[] = [];
  let chunk = '';
  for (const ch of s) {
    if (utf8.encode(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${b64(utf8.encode(w))}?=`).join(joiner);
}

function formatAddress(a: Address): string {
  const name = oneLine(a.name);
  if (!name) return a.email;
  if (ASCII.test(name)) return `"${name.replace(/["\\]/g, '\\$&')}" <${a.email}>`;
  return `${encodeWords(name, ' ')} <${a.email}>`;
}

function addressList(list: Address[]): string {
  return list.map(formatAddress).join(',\r\n ');
}

/** Only well-formed message IDs, so a reply’s threading headers can’t carry anything else. */
function messageIds(s: string): string[] {
  return (s.match(/<[^<>\s]{1,400}>/g) ?? []).filter((id) => ASCII.test(id));
}

export interface Attachment {
  name: string;
  type: string;
  bytes: Uint8Array;
  /** For a picture inside a designed email: what the design calls it. */
  cid?: string;
}

export interface Outgoing {
  to: Address[];
  cc?: Address[];
  bcc?: Address[];
  subject: string;
  body: string;
  /** The same again as HTML, when forwarding a designed email. */
  html?: string;
  files?: Attachment[];
  inReplyTo?: string;
  references?: string;
}

/** Gmail’s limit is 25 MB once encoded, which adds about a third. */
export const MAX_FILES = 18 * 1024 * 1024;

const wrapped = (bytes: Uint8Array) => b64(bytes).replace(/.{76}/g, '$&\r\n');

/** A file’s name in a header, as old and new mail apps each read it. */
function fileHeaders(f: Attachment): string {
  const name = oneLine(f.name).replace(/["\\/]/g, '_').slice(0, 150) || 'file';
  // Attached messages and multiparts can’t be base64, so those go as plain files.
  const type = /^(?!message\/|multipart\/)[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(f.type) ? f.type : 'application/octet-stream';
  const plain = name.replace(/[^\x20-\x7e]/g, '_');
  const full = plain === name ? '' : `;\r\n filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  const cid = f.cid && /^[\x21-\x7e]{1,200}$/.test(f.cid) && !/[<>]/.test(f.cid) ? `Content-ID: <${f.cid}>\r\n` : '';
  return `Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n${cid}Content-Disposition: ${cid ? 'inline' : 'attachment'};\r\n filename="${plain}"${full}`;
}

/**
 * The message as RFC 2822 text, all ASCII. With only `bcc`, there is no To header; recipients see
 * “undisclosed recipients”.
 */
export function mimeText(msg: Outgoing): string {
  const all = [...msg.to, ...(msg.cc ?? []), ...(msg.bcc ?? [])];
  if (!all.length) throw new HttpError(400, 'No recipients.');
  for (const a of all) if (!isEmail(a.email)) throw new HttpError(400, `“${a.email}” isn’t an email address.`);

  const headers = ['MIME-Version: 1.0'];
  if (msg.to.length) headers.push(`To: ${addressList(msg.to)}`);
  if (msg.cc?.length) headers.push(`Cc: ${addressList(msg.cc)}`);
  if (msg.bcc?.length) headers.push(`Bcc: ${addressList(msg.bcc)}`);
  headers.push(`Subject: ${encodeWords(oneLine(msg.subject), '\r\n ')}`);
  const parent = messageIds(msg.inReplyTo ?? '')[0];
  if (parent) {
    const refs = [...new Set([...messageIds(msg.references ?? ''), parent])];
    headers.push(`In-Reply-To: ${parent}`, `References: ${refs.slice(-20).join('\r\n ')}`);
  }
  const plain = `Content-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapped(utf8.encode(msg.body.replace(/\r?\n/g, '\r\n')))}`;
  const or = `=_or_${crypto.randomUUID()}`; // “=_” can’t turn up in base64
  const text = msg.html
    ? `Content-Type: multipart/alternative; boundary="${or}"\r\n\r\n--${or}\r\n${plain}\r\n--${or}\r\nContent-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapped(utf8.encode(msg.html))}\r\n--${or}--`
    : plain;
  if (!msg.files?.length) return `${headers.join('\r\n')}\r\n${text}`;
  const edge = `=_ligatures_${crypto.randomUUID()}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${edge}"`);
  const parts = [text, ...msg.files.map((f) => `${fileHeaders(f)}\r\n\r\n${wrapped(f.bytes)}`)];
  return `${headers.join('\r\n')}\r\n\r\n${parts.map((p) => `--${edge}\r\n${p}\r\n`).join('')}--${edge}--\r\n`;
}

/** Addresses from the browser: checked, and each only once, in the first of to, cc and bcc it’s in. */
export function readRecipients(b: { to?: unknown; cc?: unknown; bcc?: unknown }, most = 100): { to: Address[]; cc: Address[]; bcc: Address[] } {
  const seen = new Set<string>();
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : []).flatMap((r: { email?: unknown; name?: unknown }) => {
      const email = typeof r?.email === 'string' ? r.email.trim() : '';
      if (!isEmail(email)) throw new HttpError(400, `“${email.slice(0, 100) || 'blank'}” isn’t an email address.`);
      if (seen.has(email.toLowerCase())) return [];
      seen.add(email.toLowerCase());
      return [{ email, name: typeof r.name === 'string' ? r.name.slice(0, 200) : '' }];
    });
  const out = { to: list(b.to), cc: list(b.cc), bcc: list(b.bcc) };
  if (!seen.size) throw new HttpError(400, 'Add someone to send it to.');
  if (seen.size > most) throw new HttpError(400, `Gmail takes at most ${most} people on one email.`);
  return out;
}

/** What someone wrote: JSON, or a form with the same JSON as `data` and any attachments as `file`. */
export async function readCompose(request: Request): Promise<{ b: Record<string, unknown>; files: Attachment[] }> {
  if (!/^multipart\/form-data/i.test(request.headers.get('content-type') ?? '')) return { b: await readJson<Record<string, unknown>>(request), files: [] };
  if (Number(request.headers.get('content-length')) > MAX_FILES + 1024 * 1024) throw new HttpError(413, TOO_BIG, 'too_big');
  let form: FormData;
  let b: unknown;
  try {
    form = await request.formData();
    b = JSON.parse(String(form.get('data')));
  } catch {
    throw new HttpError(400, 'That message couldn’t be read.', 'bad_form');
  }
  if (!b || typeof b !== 'object') throw new HttpError(400, 'That message couldn’t be read.', 'bad_form');
  const files: Attachment[] = [];
  for (const f of form.getAll('file') as unknown as (File | string)[]) {
    if (typeof f === 'string') continue;
    files.push({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  checkFiles(files);
  return { b: b as Record<string, unknown>, files };
}

const TOO_BIG = 'Those attachments are too big for Gmail. The most is 18 MB in all.';

export function checkFiles(files: Attachment[]): void {
  if (files.reduce((n, f) => n + f.bytes.length, 0) > MAX_FILES) throw new HttpError(413, TOO_BIG, 'too_big');
  if (files.length > 50) throw new HttpError(400, 'That’s too many attachments. The most is 50.');
}

// ---------------------------------------------------------------- reading

/** RFC 2047 encoded-words (=?UTF-8?B?…?=) back to text. */
export function decodeWords(s: string): string {
  return s
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, kind: string, data: string) => {
      try {
        const bin =
          kind.toLowerCase() === 'b'
            ? atob(data)
            : data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, x: string) => String.fromCharCode(parseInt(x, 16)));
        return new TextDecoder(charset.split('*')[0]).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      } catch {
        return whole;
      }
    });
}

/** The addresses in a From, To or Cc header: `"Chen, Ava" <ava@x.com>, ben@x.com`. */
export function parseAddresses(value: string): Address[] {
  const parts: string[] = [];
  let part = '';
  let quoted = false;
  let angle = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quoted && ch === '\\') {
      part += ch + (value[++i] ?? '');
      continue;
    }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '<') angle = true;
    else if (!quoted && ch === '>') angle = false;
    if (!quoted && !angle && (ch === ',' || ch === ';')) {
      parts.push(part);
      part = '';
    } else part += ch;
  }
  parts.push(part);
  const out: Address[] = [];
  for (const p of parts) {
    const open = p.lastIndexOf('<');
    const close = p.lastIndexOf('>');
    const email = (open >= 0 && close > open ? p.slice(open + 1, close) : p).trim();
    if (!isEmail(email)) continue;
    const name = open >= 0 ? p.slice(0, open).trim().replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1') : '';
    out.push({ name: decodeWords(name).trim(), email });
  }
  return out;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', zwnj: '', shy: '', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', eacute: 'é',
};

/** An HTML email as plain text. The result is only ever shown as text, never as HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^>]*> ?/gi, '\n')
    .replace(/<li\b[^>]*> ?/gi, '\n• ')
    .replace(/<\/(p|h[1-6]|ul|ol|table|blockquote)\s*> ?/gi, '\n\n')
    .replace(/<\/?(div|tr)\b[^>]*> ?/gi, '\n')
    .replace(/<[^<>]*>/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    })
    .replace(/[\u200b\u200c\u200d\u2060\ufeff\u034f\u00ad]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Split off the earlier messages quoted under a reply. */
export function splitQuoted(raw: string): { text: string; quoted: string } {
  const lines = raw.replace(/\r\n?/g, '\n').trim().split('\n');
  let cut = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    // “On Tue, Jan 6, 2026 at 9:00 AM Ava Chen <ava@x.com> wrote:”, sometimes wrapped over a few lines.
    const wrote = /^On\b/.test(l) && /\bwrote:$/.test(lines.slice(i, i + 4).map((x) => x.trim()).join(' ').replace(/(\bwrote:).*$/, '$1'));
    const outlook = /^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}$/i.test(l) || (/^From:\s/.test(l) && /^(Sent|Date):\s/.test((lines[i + 1] ?? '').trim()));
    // Quoted lines to the very end.
    const tail = l.startsWith('>') && lines.slice(i).every((x) => !x.trim() || x.trim().startsWith('>'));
    if (wrote || outlook || tail) {
      cut = i;
      break;
    }
    if (l.startsWith('>')) while (lines[i + 1]?.trim().startsWith('>')) i++; // an answer written between quotes stays
  }
  // Nothing above the quote (a bare forward, say): show it all.
  if (cut <= 0 || !lines.slice(0, cut).join('').trim()) return { text: lines.join('\n'), quoted: '' };
  return { text: lines.slice(0, cut).join('\n').trim(), quoted: lines.slice(cut).join('\n').trim() };
}

/** Where each account’s next page starts. */
export function readCursor(s: string | null): Record<string, string> | null {
  if (!s) return null;
  try {
    const v = JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
    if (v && typeof v === 'object' && Object.values(v).every((x) => typeof x === 'string')) return v;
  } catch {
    /* falls through */
  }
  throw new HttpError(400, 'Bad page.');
}

export const writeCursor = (next: Record<string, string>) =>
  Object.keys(next).length ? btoa(JSON.stringify(next)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null;
