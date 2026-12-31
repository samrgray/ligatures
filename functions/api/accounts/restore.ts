import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { forgetCopies, previewRestore, restoreEverything } from '../../../lib/restore';

// POST /api/accounts/restore  { action, id }  → go back to how things were before a move.
//   'preview'         → what restoring replaces. Changes nothing.
//   'restore' { id }  → put it all back. Changes nothing in Google.
//   'delete'          → delete the copy, and give up access to the old account.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ action?: unknown; id?: unknown }>(request);
  switch (body.action) {
    case 'preview':
      return json(await previewRestore(env, user));
    case 'restore':
      return json(await restoreEverything(env, user, body.id));
    case 'delete':
      return json({ stillConnected: await forgetCopies(env, user.id, 'all') });
    default:
      throw new HttpError(400, 'Unknown action.');
  }
};
