// Apple Push Notification service: token-based auth (an ES256 JWT signed with the .p8 key) and
// one request per notification. Only used for reminders.
import type { Env } from './types';

export const pushConfigured = (env: Env) => !!(env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_KEY);

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

let cached: { jwt: string; at: number; kid: string } | null = null;

/** Apple wants the token refreshed between 20 and 60 minutes; reuse it for 40. */
async function providerToken(env: Env): Promise<string> {
  const t = Math.floor(Date.now() / 1000);
  if (cached && cached.kid === env.APNS_KEY_ID && t - cached.at < 40 * 60) return cached.jwt;
  const pem = String(env.APNS_KEY)
    .replace(/-----[^-]+-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64urlText(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID }));
  const body = b64urlText(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: t }));
  // WebCrypto’s ECDSA signature is already the raw r‖s form JWTs use.
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${head}.${body}`));
  const jwt = `${head}.${body}.${b64url(sig)}`;
  cached = { jwt, at: t, kid: String(env.APNS_KEY_ID) };
  return jwt;
}

export interface PushResult {
  ok: boolean;
  status: number;
  reason?: string;
  /** The token is no good any more: forget it. */
  gone: boolean;
}

export async function sendPush(
  env: Env,
  device: { token: string; env: string },
  payload: Record<string, unknown>,
  opts: { collapseId?: string } = {},
): Promise<PushResult> {
  const host = device.env === 'development' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const headers: Record<string, string> = {
    authorization: `bearer ${await providerToken(env)}`,
    'apns-topic': env.APNS_TOPIC || 'com.samrgray.ligature',
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'content-type': 'application/json',
  };
  if (opts.collapseId) headers['apns-collapse-id'] = opts.collapseId.slice(0, 64);
  const res = await fetch(`https://${host}/3/device/${device.token}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  if (res.ok) return { ok: true, status: res.status, gone: false };
  const reason = ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason;
  if (reason === 'ExpiredProviderToken') cached = null;
  const gone = res.status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic';
  return { ok: false, status: res.status, reason, gone };
}
