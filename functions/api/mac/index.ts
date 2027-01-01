import type { Data, Env } from '../../../lib/types';
import { json, now } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { randomToken, sha256Hex } from '../../../lib/crypto';
import { askMac, HELPER_VERSION, macFor, macOnline, relay } from '../../../lib/mac';

const CODE_LASTS = 15 * 60_000;

// GET /api/mac → { available, mac: { name, connectedAt, online, typing, attachments, outdated } | null }
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ env, data }) => {
  const user = requireUser(data.user);
  if (!env.RELAY) return json({ available: false, mac: null });
  const mac = await macFor(env, user.id);
  const online = !!mac && (await macOnline(env, user.id));
  // The optional typing extras: { signal: true } is on and working, false is on but not working.
  // null when the Mac didn’t say. attachments: 'on', 'denied' (waiting for macOS’s permission), 'off', or what’s wrong.
  const status = online ? await askMac<{ typing: object; attachments?: string; version?: number }>(env, user.id, 'status', {}).catch(() => null) : null;
  return json({ available: true, mac: mac && { name: mac.name, connectedAt: mac.created_at, online, typing: status?.typing ?? null, attachments: status?.attachments ?? null, outdated: !!status && (status.version ?? 1) < HELPER_VERSION } });
};

// POST /api/mac → { command }: what to paste into Terminal on the Mac. Works once, for 15 minutes.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  relay(env, user.id); // says so if this server has no relay
  const code = randomToken(24);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM mac_codes WHERE user_id = ?1 OR expires_at < ?2').bind(user.id, now()),
    env.DB.prepare('INSERT INTO mac_codes (code_hash, user_id, expires_at) VALUES (?1, ?2, ?3)').bind(await sha256Hex(code), user.id, now() + CODE_LASTS),
  ]);
  const site = new URL(request.url).origin;
  return json({ command: `curl -fsSL ${site}/mac/install.sh | bash -s -- ${site} ${code}` });
};

// DELETE /api/mac → forget the Mac. Its key stops working at once.
export const onRequestDelete: PagesFunction<Env, string, Data> = async ({ env, data }) => {
  const user = requireUser(data.user);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM macs WHERE user_id = ?1').bind(user.id),
    env.DB.prepare('DELETE FROM mac_codes WHERE user_id = ?1').bind(user.id),
  ]);
  if (env.RELAY) await relay(env, user.id).fetch('https://relay/disconnect', { method: 'POST' });
  return json({ ok: true });
};
