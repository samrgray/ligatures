import type { Env, UserRow } from './types';
import { HttpError, now } from './http';
import { sha256Hex } from './crypto';

const MINUTE = 60_000;
const ROOM = 1_000_000; // more than anyone could ask for in a minute

const whole = (s: string | undefined) => (/^\d+$/.test((s ?? '').trim()) ? Number(s) : null);

/** Rows in `meta` that belong to one person, for deleting an account. */
export const metaKeysFor = (userId: string) => [requestsKey(userId), `geocode_lock:${userId}`, `place_search:${userId}`];
const requestsKey = (userId: string) => `requests:${userId}`;

/**
 * Stops one person from using up the server: at most REQUESTS_PER_MINUTE each. Off unless that’s
 * set, since each count is a write to the database. The row holds the minute and the count as one
 * number (minute × ROOM + count), so counting takes a single statement.
 */
export async function limitRequests(env: Env, user: UserRow): Promise<void> {
  const most = whole(env.REQUESTS_PER_MINUTE);
  if (!most) return;
  const t = now();
  const row = await env.DB
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?1, CAST(CAST(?2 AS INTEGER) + 1 AS TEXT))
       ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(meta.value AS INTEGER), CAST(?2 AS INTEGER)) + 1 AS TEXT)
       RETURNING value`,
    )
    .bind(requestsKey(user.id), String(Math.floor(t / MINUTE) * ROOM))
    .first<{ value: string }>();
  if (Number(row?.value ?? 0) % ROOM <= most) return;
  const retryAfter = Math.ceil((MINUTE - (t % MINUTE)) / 1000);
  throw new HttpError(429, `That’s a lot at once. Try again in ${retryAfter} ${retryAfter === 1 ? 'second' : 'seconds'}.`, 'slow_down', { retryAfter });
}

/** How many people may have an account here. */
export function mostUsers(env: Env): number {
  const mode = signups(env);
  return mode === 'first' ? 1 : (whole(env.MAX_USERS) ?? Number.MAX_SAFE_INTEGER);
}

export function signups(env: Env): 'first' | 'invite' | 'open' {
  const mode = (env.ALLOW_SIGNUPS ?? '').trim().toLowerCase();
  return mode === 'open' || mode === 'invite' ? mode : 'first';
}

/** Is this one of INVITE_CODES? */
export async function invited(env: Env, code: string | null): Promise<boolean> {
  const codes = (env.INVITE_CODES ?? '').split(/[\s,]+/).filter(Boolean);
  if (!code || !codes.length) return false;
  // Hashed first, so how long the comparison takes says nothing about a code.
  const given = await sha256Hex(code);
  return (await Promise.all(codes.map(sha256Hex))).includes(given);
}
