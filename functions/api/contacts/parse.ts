import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { fieldsFound, findDuplicates, parsePeople } from '../../../lib/bulk';

// POST /api/contacts/parse  { text }  → the people found in pasted text, the columns worth showing
// for them, and, for each, the contacts you already have that look like the same person.
// Nothing is saved: the app creates the ones you keep one by one, like New Contact.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const { text } = await readJson<{ text?: unknown }>(request);
  if (typeof text !== 'string') throw new HttpError(400, 'Paste some people to add.');
  if (text.length > 500_000) throw new HttpError(400, 'That’s too much text. Try fewer people at a time.');
  const people = parsePeople(text);

  const rows = (
    await env.DB
      .prepare(
        `SELECT c.id, c.data_json, a.provider FROM contacts c JOIN accounts a ON a.id = c.account_id
         WHERE c.user_id = ?1 AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.archived_at IS NULL`,
      )
      .bind(user.id)
      .all<{ id: string; data_json: string; provider: string }>()
  ).results;
  const existing = rows.map((r) => {
    const card = provider(r.provider).toCard(JSON.parse(r.data_json));
    return {
      id: r.id,
      givenName: card.givenName,
      familyName: card.familyName,
      displayName: card.displayName,
      emails: card.emails.map((e) => e.value),
      phones: card.phones.map((p) => p.value),
    };
  });
  const matches = findDuplicates(people, existing);

  return json({
    fields: fieldsFound(people),
    people: people.map((p, i) => ({ ...p, matches: matches[i] })),
  });
};
