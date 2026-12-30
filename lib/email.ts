// Builds a plain-text email as an RFC 2822 message for the Gmail API.
// Everything non-ASCII (curly quotes, accents, emoji) is UTF-8: headers as RFC 2047
// encoded-words, the body as base64.

import { HttpError } from './http';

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

/**
 * Returns the message as base64url, ready for `users.messages.send`.
 * With only `bcc`, there is no To header; recipients see “undisclosed recipients”.
 */
export function buildEmail(msg: { to: Address[]; bcc?: Address[]; subject: string; body: string; inReplyTo?: string; references?: string }): string {
  const all = [...msg.to, ...(msg.bcc ?? [])];
  if (!all.length) throw new HttpError(400, 'No recipients.');
  for (const a of all) if (!isEmail(a.email)) throw new HttpError(400, `“${a.email}” isn’t an email address.`);

  const headers = ['MIME-Version: 1.0'];
  if (msg.to.length) headers.push(`To: ${addressList(msg.to)}`);
  if (msg.bcc?.length) headers.push(`Bcc: ${addressList(msg.bcc)}`);
  headers.push(`Subject: ${encodeWords(oneLine(msg.subject), '\r\n ')}`);
  const parent = messageIds(msg.inReplyTo ?? '')[0];
  if (parent) {
    const refs = [...new Set([...messageIds(msg.references ?? ''), parent])];
    headers.push(`In-Reply-To: ${parent}`, `References: ${refs.slice(-20).join('\r\n ')}`);
  }
  headers.push('Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64');

  const body = b64(utf8.encode(msg.body.replace(/\r?\n/g, '\r\n'))).replace(/.{76}/g, '$&\r\n');
  const message = `${headers.join('\r\n')}\r\n\r\n${body}`;
  return btoa(message).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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
