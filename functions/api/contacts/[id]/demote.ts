import type { Data, Env } from '../../../../lib/types';
import { HttpError, json, readJson } from '../../../../lib/http';
import { requireUser } from '../../../../lib/session';
import { loadContact } from '../../../../lib/contacts';
import { contactPayload } from '../../../../lib/payload';
import { changed, toDraft } from '../../../../lib/demote';

// POST /api/contacts/:id/demote  { etag }  → turn a real contact into a draft: keep everything
// Google has (fields, photo, lists) here, then delete it from Google. Your fields and
// relationships stay. Only if it hasn’t changed since you opened it.
export const onRequestPost: PagesFunction<Env, 'id', Data> = async ({ request, env, data, params }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ etag?: unknown }>(request);
  const { row, account } = await loadContact(env.DB, user, String(params.id));
  if (row.draft) throw new HttpError(400, 'This contact is already a draft.');
  if (row.archived_at) throw new HttpError(409, 'This contact is archived. Restore it first.', 'archived');
  if (typeof body.etag !== 'string' || body.etag !== row.etag) throw changed();
  const saved = await toDraft(env, account, row);
  return json(await contactPayload(env.DB, user, saved, account));
};
