// Talking to your Mac through the relay (workers/relay), for Signal, iMessage and texts.
// The helper on the Mac (public/mac/helper.mjs) does the work. No message is ever stored here.
import type { Env, UserRow } from './types';
import { HttpError } from './http';
import { loadContact } from './contacts';
import { provider } from './providers';

/** The helper’s VERSION in public/mac/helper.mjs. Settings offers an update to a Mac with an older one. */
export const HELPER_VERSION = 6;

export type Service = 'signal' | 'imessage';

export interface MacRow {
  user_id: string;
  token_hash: string;
  name: string;
  created_at: number;
}

export const macFor = (env: Env, userId: string) => env.DB.prepare('SELECT * FROM macs WHERE user_id = ?1').bind(userId).first<MacRow>();

export function relay(env: Env, userId: string): DurableObjectStub {
  if (!env.RELAY) throw new HttpError(501, 'Messages from a Mac aren’t set up on this server.', 'no_relay');
  return env.RELAY.get(env.RELAY.idFromName(userId));
}

export async function macOnline(env: Env, userId: string): Promise<boolean> {
  try {
    const r = await relay(env, userId).fetch('https://relay/status');
    return (await r.json<{ online: boolean }>()).online;
  } catch {
    return false; // the relay itself is down or being updated
  }
}

/** Asks the Mac to do something and waits for the answer. */
export async function askMac<T>(env: Env, userId: string, op: 'inbox' | 'search' | 'history' | 'group' | 'send' | 'start' | 'change' | 'expire' | 'read' | 'typing' | 'status', args: unknown): Promise<T> {
  if (!(await macFor(env, userId))) throw new HttpError(409, 'Connect your Mac first.', 'no_mac');
  const sending = op === 'send' || op === 'start';
  let r: Answer;
  try {
    const res = await relay(env, userId).fetch('https://relay/call', { method: 'POST', body: JSON.stringify({ op, args, timeout: sending ? 50_000 : 25_000 }) });
    r = await res.json();
  } catch {
    r = { ok: false, code: 'mac_lost' }; // the relay went away partway
  }
  if (r.ok) return withoutIds(r.result) as T;
  if ((op === 'change' || op === 'expire') && (r.code === 'mac_timeout' || r.code === 'mac_lost')) throw new HttpError(504, 'Your Mac didn’t confirm that. Check the conversation.', 'unsure');
  throw refusal(r, sending);
}

/** Helpers before version 3 could give Beeper’s ID for someone (@signal_…:beeper.local) as their name. */
function withoutIds(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(withoutIds);
  if (!x || typeof x !== 'object') return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'sender' && typeof v === 'string' && /^@[^\s:]+:\S+$/.test(v) ? '' : withoutIds(v)]));
}

type Answer = { ok: true; result: unknown } | { ok: false; code: string; error?: string };

function refusal(r: { code: string; error?: string }, sending: boolean): HttpError {
  if (r.code === 'mac_offline') return new HttpError(503, sending ? 'Your Mac isn’t connected, so this wasn’t sent.' : 'Your Mac isn’t connected. It may be asleep or offline.', 'mac_offline');
  if (r.code === 'mac_timeout' || r.code === 'mac_lost') {
    // It may have gone out, so never say that it didn’t.
    if (sending) return new HttpError(504, 'Your Mac didn’t confirm this was sent. Check the conversation before sending it again.', 'unsure');
    return new HttpError(504, 'Your Mac took too long to answer.', 'mac_timeout');
  }
  if (r.code === 'too_big') return new HttpError(413, 'That’s too big to send from here. The most is 40 MB.', 'too_big');
  return new HttpError(r.code === 'unsure' ? 504 : 502, r.error || 'Your Mac couldn’t do that.', r.code);
}

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const FILE_MAX = 40 * 1024 * 1024;

/** What to tell the Mac about a file: its name, and for a voice message, how long it is. */
export interface About {
  name?: string;
  voice?: boolean;
  duration?: number;
}

/** Hands a photo or other file to the Mac, ready to send. It passes straight through. */
export async function fileToMac(env: Env, userId: string, body: ReadableStream, type: string, about: About = {}): Promise<{ photo: string }> {
  if (!(await macFor(env, userId))) throw new HttpError(409, 'Connect your Mac first.', 'no_mac');
  let r: Answer;
  try {
    r = await (await relay(env, userId).fetch('https://relay/upload', { method: 'POST', body, headers: { 'content-type': type, 'x-about': encodeURIComponent(JSON.stringify(about)) } })).json();
  } catch {
    r = { ok: false, code: 'mac_lost' };
  }
  if (r.ok) return r.result as { photo: string };
  // Nothing has been sent to anyone yet, so there’s nothing to be unsure about.
  throw refusal(r.code === 'mac_offline' ? { code: 'x', error: 'Your Mac isn’t connected, so nothing was sent.' } : r, false);
}

/** A photo or other file from a message, live from the Mac. */
export async function fileFromMac(env: Env, userId: string, op: 'photo' | 'file', args: unknown): Promise<Response> {
  if (!(await macFor(env, userId))) throw new HttpError(409, 'Connect your Mac first.', 'no_mac');
  let res: Response;
  try {
    res = await relay(env, userId).fetch('https://relay/call', { method: 'POST', body: JSON.stringify({ op, args, timeout: op === 'photo' ? 40_000 : 110_000 }) });
  } catch {
    throw refusal({ code: 'mac_lost' }, false);
  }
  const type = res.headers.get('content-type') ?? '';
  // Without a size, it’s the relay’s own answer: something went wrong.
  if (!res.headers.has('x-size') || (op === 'photo' && !PHOTO_TYPES.includes(type))) {
    const r = type.startsWith('application/json') ? await res.json<Answer>() : null;
    throw refusal(r && !r.ok ? r : { code: 'mac_error' }, false);
  }
  const show = /^(audio|video)\/[\w.+-]+$/.test(type) || PHOTO_TYPES.includes(type);
  return new Response(res.body, {
    headers: {
      'content-type': show ? type : 'application/octet-stream',
      // Anything else is a download: it never opens as part of Ligatures.
      ...(show ? {} : { 'content-disposition': 'attachment' }),
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** +15035550117, or '' if it can’t be told. Numbers without a country code are taken as US/Canada. */
export function e164(raw: string): string {
  const s = raw.replace(/(?:x|ext\.?|extension)\s*\d+$/i, '').trim();
  const d = s.replace(/\D/g, '');
  if (s.startsWith('+')) return d.length >= 7 && d.length <= 15 ? `+${d}` : '';
  if (s.startsWith('00') && d.length >= 9) return `+${d.slice(2)}`;
  if (d.length === 10) return `+1${d}`;
  return d.length === 11 && d[0] === '1' ? `+${d}` : '';
}

/** Everyone in Ligatures and how they can be messaged: [contact ID, name, numbers, addresses]. */
export async function everyone(env: Env, userId: string) {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.data_json, a.provider FROM contacts c JOIN accounts a ON a.id = c.account_id
     WHERE a.user_id = ?1 AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.archived_at IS NULL`,
  )
    .bind(userId)
    .all<{ id: string; data_json: string | null; provider: string }>();
  return results.map((r) => {
    const card = provider(r.provider).toCard(JSON.parse(r.data_json ?? '{}'));
    return { id: r.id, phones: card.phones.map((p) => e164(p.value)).filter(Boolean), emails: card.emails.map((e) => e.value.trim().toLowerCase()).filter(Boolean) };
  });
}

/** The numbers and addresses a contact can be messaged at. */
export async function reachable(env: Env, user: UserRow, contactId: string) {
  const { row, account } = await loadContact(env.DB, user, contactId);
  const card = provider(account.provider).toCard(JSON.parse(row.data_json ?? '{}'));
  const uniq = (list: string[]) => [...new Set(list.filter(Boolean))];
  return { phones: uniq(card.phones.map((p) => e164(p.value))), emails: uniq(card.emails.map((e) => e.value.trim().toLowerCase())) };
}
