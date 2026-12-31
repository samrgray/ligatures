import type { AccountRow, ContactRow, Env } from './types';
import { provider } from './providers';
import { cached, sortKeyFor } from './contacts';
import { HttpError, now } from './http';
import { carryOriginal } from './photos';

export const changed = () => new HttpError(409, 'This contact changed in Google since you opened it. Reload and try again.', 'conflict');

/** Turn a real contact into a draft: keep everything Google has here, then delete it from Google. */
export async function toDraft(env: Env, account: AccountRow, row: ContactRow): Promise<ContactRow> {
  const p = provider(account.provider);
  const ctx = { env, db: env.DB, account };

  // 1. Keep everything first: every field Google has, and the photo itself.
  const snap = await p.snapshot(ctx, row.provider_contact_id);
  const raw = p.setDraftPhoto(snap.raw, snap.photo);
  // 2. Then delete it from Google, but only the copy we just kept.
  const result = await p.deleteContacts(ctx, [cached(row)]);
  if (!result.deleted.length && !result.gone.length) throw changed();

  const card = p.toCard(raw);
  const t = now();
  const draftId = `draft:${row.id}`;
  const etag = crypto.randomUUID();
  await env.DB
    .prepare(
      `UPDATE contacts SET provider_contact_id = ?2, etag = ?3, display_name = ?4, sort_key = ?5, data_json = ?6,
         link_stamped = 1, draft = 1, updated_at = ?7 WHERE id = ?1`,
    )
    .bind(row.id, draftId, etag, card.displayName, sortKeyFor(card), JSON.stringify(raw), t)
    .run();
  await carryOriginal(env.DB, row.id, p.toCard(JSON.parse(row.data_json ?? '{}')).photoUrl, card.photoUrl);
  const saved = { ...row, provider_contact_id: draftId, etag, data_json: JSON.stringify(raw), draft: 1, link_stamped: 1 };
  return saved;
}
