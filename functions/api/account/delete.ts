import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { destroySession, requireUser } from '../../../lib/session';
import { deleteAccount } from '../../../lib/account';

// POST /api/account/delete  { confirm: "delete" }  → { ok, stillConnected }
// Deletes your account and everything Ligatures keeps for you, and gives up its access to Google.
// stillConnected: providers that didn’t confirm that, to remove by hand.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ confirm?: unknown } | null>(request);
  if (body?.confirm !== 'delete') throw new HttpError(400, 'Type “delete” to confirm.');
  const stillConnected = await deleteAccount(env, user);
  return json({ ok: true, stillConnected }, 200, { 'set-cookie': await destroySession(env.DB, request) });
};
