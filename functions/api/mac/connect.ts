import type { Data, Env } from '../../../lib/types';
import { HttpError } from '../../../lib/http';
import { sha256Hex } from '../../../lib/crypto';
import { relay } from '../../../lib/mac';

// GET /api/mac/connect (WebSocket, Authorization: Bearer <the Mac’s key>) → the line to the relay.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env }) => {
  const token = /^Bearer ([\w-]{20,200})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  const mac = token && (await env.DB.prepare('SELECT user_id FROM macs WHERE token_hash = ?1').bind(await sha256Hex(token)).first<{ user_id: string }>());
  if (!mac) throw new HttpError(401, 'This Mac isn’t connected to Ligatures any more.', 'unknown_mac');
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, 'Expected a WebSocket.');
  return relay(env, mac.user_id).fetch(new Request('https://relay/connect', { headers: { upgrade: 'websocket' } }));
};
