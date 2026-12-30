import type { Data, Env, Group } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { accountsFor } from '../../../lib/contacts';
import { SCHEMA, SYSTEM, buildPrompt, cleanDate, resolve, type FieldEntry, type ListEntry, type RosterEntry } from '../../../lib/updates';
import { aiFor } from '../../../lib/ai';

// POST /api/updates/parse  { text, today: 'YYYY-MM-DD', accountId? }  → the changes a spoken or
// typed note asks for, person by person, to check before any are made. Nothing is saved.
// `today` is the date where you are; accountId is where someone new would go.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ text?: unknown; today?: unknown; accountId?: unknown }>(request);
  const note = typeof body.text === 'string' ? body.text.trim() : '';
  if (!note) throw new HttpError(400, 'Say or type who you saw and what changed.');
  if (note.length > 20_000) throw new HttpError(400, 'That’s too long. Try it in parts.');
  const { ai, model } = aiFor(env, user);
  const today = cleanDate(body.today) || new Date().toISOString().slice(0, 10);

  const rows = (
    await env.DB
      .prepare(
        `SELECT c.id, c.account_id, c.data_json, a.provider FROM contacts c JOIN accounts a ON a.id = c.account_id
         WHERE c.user_id = ?1 AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.archived_at IS NULL ORDER BY c.sort_key`,
      )
      .bind(user.id)
      .all<{ id: string; account_id: string; data_json: string; provider: string }>()
  ).results;
  const roster: RosterEntry[] = rows.flatMap((r) => {
    const card = provider(r.provider).toCard(JSON.parse(r.data_json));
    const name = [card.givenName, card.familyName].filter(Boolean).join(' ') || card.displayName || card.organization;
    return name ? [{ id: r.id, accountId: r.account_id, name, organization: card.organization === name ? '' : card.organization }] : [];
  });
  // Last seen has its own kind of change; a list’s own fields only fit people on that list.
  const fields = (
    await env.DB.prepare('SELECT id, label, type, key FROM field_defs WHERE user_id = ?1 AND list_id IS NULL ORDER BY position, created_at').bind(user.id).all<FieldEntry>()
  ).results.filter((f) => f.key !== 'last_seen' && f.key !== 'last_seen_at');
  const accounts = await accountsFor(env.DB, user.id);
  const allLists: ListEntry[] = accounts.flatMap((a) =>
    (JSON.parse(a.groups_json ?? '[]') as Group[]).filter((g) => g.id !== 'contactGroups/myContacts').map((g) => ({ ...g, accountId: a.id })),
  );
  const lists = [...new Set(allLists.map((l) => l.name))];
  const accountId = accounts.find((a) => a.id === body.accountId)?.id ?? accounts[0]?.id ?? '';

  const raw = await ai.readJson({ model, system: SYSTEM, prompt: buildPrompt(note, today, roster, fields, lists), schema: SCHEMA });
  return json({ ...resolve(raw, today, roster, fields, lists, allLists, accountId), ai: ai.name });
};
