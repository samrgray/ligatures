import type { Env } from './types';
import { HttpError } from './http';

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64(s: string): Uint8Array {
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  const b = atob(std + '==='.slice((std.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(input)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** PKCE S256 challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
}

// Saved access to people’s accounts is encrypted with AES-256-GCM before it reaches the database.
// (Quantum computers threaten public-key encryption; a 256-bit symmetric key like this holds up.)
//
// The main key is TOKEN_ENCRYPTION_KEY (base64, 32 bytes) when set; otherwise it’s derived from
// GOOGLE_CLIENT_SECRET, so a self-hosted install works with just the Google credentials. Each
// account gets its own key from the main one, so one account’s credentials can’t be read as another’s.
//
// Setting or changing the key signs no one out: anything saved under GOOGLE_CLIENT_SECRET, or
// under TOKEN_ENCRYPTION_KEY_OLD, still opens, and is saved under the current key at its next use.
//
// This protects a copied database or backup. It can’t protect against someone who has the
// server’s secrets or can run code on it, since the server has to open these to do its work.

async function mainKeys(env: Env): Promise<Uint8Array[]> {
  const keys: Uint8Array[] = [];
  for (const name of ['TOKEN_ENCRYPTION_KEY', 'TOKEN_ENCRYPTION_KEY_OLD'] as const) {
    const value = env[name]?.trim();
    if (!value) continue;
    let raw: Uint8Array | null = null;
    try {
      raw = fromB64(value);
    } catch {
      /* reported below */
    }
    if (raw?.length !== 32) throw new HttpError(500, `${name} must be 32 bytes, base64-encoded.`, 'not_configured');
    keys.push(raw);
  }
  if (env.GOOGLE_CLIENT_SECRET) keys.push(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`ligature-token-key:${env.GOOGLE_CLIENT_SECRET}`))));
  if (!keys.length) throw new HttpError(500, 'No encryption key: set GOOGLE_CLIENT_SECRET or TOKEN_ENCRYPTION_KEY.', 'not_configured');
  return keys;
}

async function accountKey(main: Uint8Array, accountId: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', main, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(`ligature credentials v2:${accountId}`) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Seal an account’s credentials. Only `decryptJson` with the same account ID opens them. */
export async function encryptJson(env: Env, accountId: string, value: unknown): Promise<string> {
  const [main] = await mainKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await accountKey(main, accountId), enc.encode(JSON.stringify(value)));
  return `v2.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

export async function decryptJson<T>(env: Env, accountId: string, payload: string): Promise<T> {
  const [v, iv, ct] = payload.split('.');
  if ((v === 'v1' || v === 'v2') && iv && ct) {
    for (const main of await mainKeys(env)) {
      try {
        // v1, from before Dec 30, 2026: the main key itself, shared by every account.
        const key = v === 'v2' ? await accountKey(main, accountId) : await crypto.subtle.importKey('raw', main, 'AES-GCM', false, ['decrypt']);
        return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(ct)))) as T;
      } catch {
        /* not this key */
      }
    }
  }
  // Happens if the encryption key was lost or changed. The fix is a fresh sign-in.
  throw new HttpError(401, 'Stored credentials are unreadable. Sign in with Google again.', 'reauth');
}
