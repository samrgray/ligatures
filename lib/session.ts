import type { UserRow } from './types';
import { randomToken, sha256Hex } from './crypto';
import { HttpError, now } from './http';
import { DEFAULT_FIELDS } from './schema';
import { APP_DEVICE, deviceName } from './device';

const COOKIE = 'lig_session';
const MAX_AGE_S = 60 * 60 * 24 * 30;
/** The iOS app stays signed in for a year (it can’t be phished for the cookie, and signing out ends it). */
const APP_MAX_AGE_S = 60 * 60 * 24 * 365;
/** How often a sign-in’s “last used” is written down. */
const SEEN_EVERY = 60 * 60_000;

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export function cookieAttrs(request: Request): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export async function createSession(db: D1Database, request: Request, userId: string): Promise<string> {
  const token = randomToken();
  const t = now();
  await db
    .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, device, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?3)')
    .bind(await sha256Hex(token), userId, t, t + MAX_AGE_S * 1000, deviceName(request.headers.get('user-agent')))
    .run();
  return `${COOKIE}=${token}${cookieAttrs(request)}; Max-Age=${MAX_AGE_S}`;
}

/** A session for the iOS app. Returns the raw token, which the app keeps in its Keychain. */
export async function createAppSession(db: D1Database, userId: string): Promise<string> {
  const token = randomToken();
  const t = now();
  await db
    .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, device, last_seen_at) VALUES (?1, ?2, ?3, ?4, ?5, ?3)')
    .bind(await sha256Hex(token), userId, t, t + APP_MAX_AGE_S * 1000, APP_DEVICE)
    .run();
  return token;
}

/** The app sends `Authorization: Bearer <token>`; the web app uses the cookie. */
function sessionToken(request: Request): string | null {
  const auth = request.headers.get('authorization') ?? '';
  const m = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(auth);
  return m ? m[1] : readCookie(request, COOKIE);
}

/** The sign-in this request came with: its ID in the sessions table. */
export async function sessionId(request: Request): Promise<string | null> {
  const token = sessionToken(request);
  return token ? sha256Hex(token) : null;
}

export async function loadSessionUser(db: D1Database, request: Request): Promise<UserRow | null> {
  const id = await sessionId(request);
  if (!id) return null;
  const t = now();
  const row = await db
    .prepare(
      `SELECT u.*, s.last_seen_at AS session_seen FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?1 AND s.expires_at > ?2`,
    )
    .bind(id, t)
    .first<UserRow & { session_seen: number | null }>();
  if (!row) return null;
  const { session_seen, ...user } = row;
  if (!session_seen || t - session_seen > SEEN_EVERY) {
    // Also names sign-ins from before devices were listed.
    const device = request.headers.has('authorization') ? APP_DEVICE : deviceName(request.headers.get('user-agent'));
    await db.prepare('UPDATE sessions SET last_seen_at = ?2, device = COALESCE(device, ?3) WHERE id = ?1').bind(id, t, device).run();
  }
  return user;
}

export async function destroySession(db: D1Database, request: Request): Promise<string> {
  const id = await sessionId(request);
  if (id) await db.prepare('DELETE FROM sessions WHERE id = ?1').bind(id).run();
  return clearedCookie(request);
}

export const clearedCookie = (request: Request) => `${COOKIE}=${cookieAttrs(request)}; Max-Age=0`;

export function requireUser(user: UserRow | null): UserRow {
  if (!user) throw new HttpError(401, 'Sign in first.', 'signed_out');
  return user;
}

/** Null if there are already `most` people. Checked as the row is added, so two at once can’t both take the last place. */
export async function createUser(db: D1Database, displayName: string | null, most: number): Promise<string | null> {
  const id = crypto.randomUUID();
  const t = now();
  const stmts = [
    db
      .prepare('INSERT INTO users (id, display_name, read_only, created_at) SELECT ?1, ?2, 0, ?3 WHERE (SELECT COUNT(*) FROM users) < ?4')
      .bind(id, displayName, t, most),
    ...DEFAULT_FIELDS.map((f, i) =>
      db
        .prepare('INSERT INTO field_defs (id, user_id, label, type, position, created_at, key) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM users WHERE id = ?2)')
        .bind(crypto.randomUUID(), id, f.label, f.type, i, t, f.key ?? null),
    ),
  ];
  const [added] = await db.batch(stmts);
  return added.meta.changes ? id : null;
}
