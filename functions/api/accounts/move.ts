import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { finishMove, keepCopies, moveLists, movingAccounts, previewMove, type Pair } from '../../../lib/move';

const strings = (v: unknown, max: number): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string')) throw new HttpError(400, 'Expected a list of contacts.');
  return v as string[];
};

// POST /api/accounts/move  { action, from, to, … }  → move what Ligatures keeps from one of your
// connected accounts to another. In this order:
//   'preview'                        → who matches whom, and what comes along. Changes nothing.
//   'lists'   { pairs }              → the old account’s lists, made in the new one (changes Google).
//   'copy'    { ids }                → up to 20 people who’ll become drafts, copied whole.
//   'finish'  { pairs, keep, leave } → the move, all or nothing; then the old account is disconnected.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ action?: unknown; from?: unknown; to?: unknown; pairs?: unknown; ids?: unknown; keep?: unknown; leave?: unknown }>(request);
  const { from, to } = await movingAccounts(env.DB, user, body.from, body.to);
  const pairs = (): Pair[] => {
    const v = body.pairs ?? [];
    if (!Array.isArray(v) || v.length > 20000 || v.some((x) => typeof x?.id !== 'string' || typeof x?.into !== 'string')) throw new HttpError(400, 'Expected pairs of contacts.');
    return v.map((x) => ({ id: x.id, into: x.into }));
  };
  switch (body.action) {
    case 'preview':
      return json(await previewMove(env, from, to));
    case 'lists':
      return json(await moveLists(env, from, to, pairs()));
    case 'copy':
      await keepCopies(env, user, from, strings(body.ids, 20));
      return json({ ok: true });
    case 'finish':
      return json(await finishMove(env, user, from, to, pairs(), strings(body.keep, 20000), strings(body.leave, 20000)));
    default:
      throw new HttpError(400, 'Unknown action.');
  }
};
