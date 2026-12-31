import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { createPeople, finishMove, keepCopies, moveDetails, moveLists, movingAccounts, previewMove, undoMove, type DetailItem, type Pair } from '../../../lib/move';

const strings = (v: unknown, max: number): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string')) throw new HttpError(400, 'Expected a list of contacts.');
  return v as string[];
};

// POST /api/accounts/move  { action, from, to, … }  → move what Ligatures keeps from one of your
// connected accounts to another. In this order:
//   'preview'                        → who matches whom, and what comes along. Changes nothing.
//   'details' { items }              → add what up to 10 matched people are missing (changes Google).
//   'create'  { ids }                → up to 10 people with no match, created there (changes Google).
//   'lists'   { pairs }              → the old account’s lists, made in the new one (changes Google).
//   'copy'    { ids }                → up to 20 people who’ll become drafts, copied whole.
//   'finish'  { pairs, keep, leave } → the move, all or nothing; then the old account is disconnected.
//   'undo'                           → take back some of what the above changed in Google.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ action?: unknown; from?: unknown; to?: unknown; pairs?: unknown; ids?: unknown; keep?: unknown; leave?: unknown; items?: unknown }>(request);
  if (body.action === 'undo') return json(await undoMove(env, user));
  const { from, to } = await movingAccounts(env.DB, user, body.from, body.to);
  const pairs = (): Pair[] => {
    const v = body.pairs ?? [];
    if (!Array.isArray(v) || v.length > 20000 || v.some((x) => typeof x?.id !== 'string' || typeof x?.into !== 'string')) throw new HttpError(400, 'Expected pairs of contacts.');
    return v.map((x) => ({ id: x.id, into: x.into }));
  };
  switch (body.action) {
    case 'preview':
      return json(await previewMove(env, from, to));
    case 'details': {
      const v = body.items;
      const ok = (x: Partial<DetailItem> | null) => x && [x.id, x.into, x.etag, x.intoEtag].every((y) => typeof y === 'string') && x.picks && typeof x.picks === 'object';
      if (!Array.isArray(v) || v.length > 10 || !v.every(ok)) throw new HttpError(400, 'Expected up to 10 pairs of contacts.');
      return json(await moveDetails(env, user, from, to, v as DetailItem[]));
    }
    case 'create':
      return json(await createPeople(env, user, from, to, strings(body.ids, 10)));
    case 'lists':
      return json(await moveLists(env, user, from, to, pairs()));
    case 'copy':
      await keepCopies(env, user, from, strings(body.ids, 20));
      return json({ ok: true });
    case 'finish':
      return json(await finishMove(env, user, from, to, pairs(), strings(body.keep, 20000), strings(body.leave, 20000)));
    default:
      throw new HttpError(400, 'Unknown action.');
  }
};
