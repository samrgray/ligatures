import type { AccountRow, CardEdit, ContactRow, Data, Env, Group } from '../../../lib/types';
import { HttpError, json, now, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { provider } from '../../../lib/providers';
import { cached, loadContact, refreshContacts, saveDraft, saveFromProvider, setDraftMembership, stampLink } from '../../../lib/contacts';
import { contactPayload } from '../../../lib/payload';
import { fieldValues, recordEdit } from '../../../lib/edits';
import { addLocal, isLocal } from '../../../lib/lists';
import { fieldSource, rememberMentions } from '../../../lib/mentions';
import { cleanAt, cleanNote } from '../reminders';
import { CHANGE_KINDS, cleanDate, type Change } from '../../../lib/updates';

type Incoming = Change & { at?: number; was?: string };
const CARD_KINDS = new Set(['company', 'title', 'phone', 'email']);

/** What a card edit for these changes looks like, given the contact as it is right now. */
function cardEdit(row: ContactRow, account: AccountRow, changes: Incoming[]): CardEdit {
  const card = provider(account.provider).toCard(JSON.parse(row.data_json ?? '{}'));
  const edit: CardEdit = {};
  // Replacing something: only what you saw being replaced.
  const check = (c: Incoming, current: string) => {
    if (c.was !== undefined && c.was.trim() !== current.trim() && c.value.trim() !== current.trim()) {
      throw new HttpError(409, 'This contact changed since you checked these updates. Open them to see what’s there now.', 'conflict');
    }
  };
  const digits = (s: string) => s.replace(/\D/g, '');
  for (const c of changes) {
    if (c.kind === 'company') {
      check(c, card.organization);
      edit.organization = c.value;
    } else if (c.kind === 'title') {
      check(c, card.title);
      edit.title = c.value;
    } else if (c.kind === 'phone') {
      const list = edit.phones ?? card.phones;
      if (!list.some((p) => digits(p.value) === digits(c.value))) edit.phones = [...list, { value: c.value, label: 'mobile' }];
    } else if (c.kind === 'email') {
      const list = edit.emails ?? card.emails;
      if (!list.some((p) => p.value.toLowerCase() === c.value.toLowerCase())) edit.emails = [...list, { value: c.value, label: 'other' }];
    }
  }
  return edit;
}

function clean(v: unknown): Incoming {
  const c = (v ?? {}) as Record<string, unknown>;
  const kind = c.kind as Change['kind'];
  if (!CHANGE_KINDS.includes(kind)) throw new HttpError(400, 'Unknown kind of update.');
  const value = typeof c.value === 'string' ? c.value.trim().slice(0, 2000) : '';
  if (!value && !['seen', 'list', 'reminder', 'field'].includes(kind)) throw new HttpError(400, 'An update is empty. Fill it in or turn it off.');
  const out: Incoming = { kind, value };
  if (kind === 'seen') {
    out.date = cleanDate(c.date);
    if (!out.date) throw new HttpError(400, 'Pick the day you saw them.');
  }
  if (kind === 'reminder') out.at = cleanAt(c.at);
  if (kind === 'field') {
    out.fieldId = typeof c.fieldId === 'string' ? c.fieldId : '';
    out.add = c.add === true;
  }
  if (kind === 'list') out.listId = typeof c.listId === 'string' ? c.listId : '';
  if (typeof c.was === 'string') out.was = c.was;
  return out;
}

// POST /api/updates/apply  { contactId, changes }  → make checked updates to one person.
// Changes are made in three parts (Ligatures’ own data, Google’s fields, then lists), and `done`
// says which positions were made, so if one part fails, trying again doesn’t repeat the others.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ contactId?: unknown; changes?: unknown }>(request);
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length > 50) throw new HttpError(400, 'Choose some updates to make.');
  const changes = body.changes.map(clean);
  let { row, account } = await loadContact(env.DB, user, String(body.contactId ?? ''));
  if (row.archived_at) throw new HttpError(409, 'This contact is archived. Restore it to update it.', 'archived');
  if (row.deleted_at) throw new HttpError(404, 'This contact no longer exists.');
  const p = provider(account.provider);
  const ctx = { env, db: env.DB, account };
  const t = now();
  const done: number[] = [];
  // What to remember so this can be undone.
  const seen: string[] = [];
  const fieldsBefore = await fieldValues(env.DB, row.id);
  let cardBefore = row;
  let cardAfter = row;
  const finish = (test: (c: Incoming) => boolean) => changes.forEach((c, i) => test(c) && done.push(i));
  let error: HttpError | null = null;
  const attempt = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      error ??= e instanceof HttpError ? e : new HttpError(500, 'Something went wrong on the server.', 'server_error');
    }
  };

  // Yours, kept only in Ligatures. First, in one batch: it’s most of what a note says, and it can’t clash.
  const own = changes.filter((c) => ['seen', 'field', 'note', 'reminder'].includes(c.kind));
  if (own.length) {
    await attempt(async () => {
      const defs = (
        await env.DB.prepare('SELECT id, label, type, key, account_id, list_id FROM field_defs WHERE user_id = ?1 ORDER BY position, created_at')
          .bind(user.id)
          .all<{ id: string; label: string; type: string; key: string | null; account_id: string | null; list_id: string | null }>()
      ).results;
      const current = new Map(
        (await env.DB.prepare('SELECT field_id, value FROM field_values WHERE contact_id = ?1').bind(row.id).all<{ field_id: string; value: string }>()).results.map((v) => [v.field_id, v.value]),
      );
      const set = new Map<string, string>();
      const value = (id: string) => set.get(id) ?? current.get(id) ?? '';
      const stmts: D1PreparedStatement[] = [];
      for (const c of own) {
        if (c.kind === 'seen') {
          const day = defs.find((f) => f.key === 'last_seen');
          const where = defs.find((f) => f.key === 'last_seen_at');
          if (!day || !where) throw new HttpError(500, 'The Last seen field is missing.');
          // “Last” seen only moves forward; an older meeting is still logged below.
          if (c.date! >= value(day.id)) {
            set.set(day.id, c.date!);
            set.set(where.id, c.value);
          }
          const sighting = crypto.randomUUID();
          seen.push(sighting);
          stmts.push(
            env.DB
              .prepare(`INSERT INTO interactions (id, user_id, contact_id, channel, mode, subject, body, occurred_at, batch_id) VALUES (?1, ?2, ?3, 'in_person', 'seen', ?4, NULL, ?5, NULL)`)
              .bind(sighting, user.id, row.id, c.value, Date.parse(`${c.date}T12:00:00Z`)),
          );
        } else if (c.kind === 'field' || c.kind === 'note') {
          // Notes go to Private notes, or any long text field of yours, which never leave Ligatures.
          const everyone = defs.filter((f) => !f.list_id && f.type === 'longtext');
          const f = c.kind === 'field' ? defs.find((x) => x.id === c.fieldId) : everyone.find((x) => /^private notes$/i.test(x.label.trim())) ?? everyone[0];
          if (!f) throw new HttpError(400, c.kind === 'field' ? 'That field no longer exists.' : 'Notes need a long text field. Add one in Your Fields, then try again.');
          if (f.type === 'date' && c.value && !cleanDate(c.value)) throw new HttpError(400, `Pick a date for ${f.label}.`);
          const old = value(f.id).trimEnd();
          if (c.kind === 'field' && !c.add && c.was !== undefined && c.was.trim() !== old.trim() && old.trim() !== c.value) {
            throw new HttpError(409, `${f.label} changed since you checked these updates.`, 'conflict');
          }
          const add = c.kind === 'note' || c.add;
          set.set(f.id, (add && old ? `${old}${f.type === 'longtext' ? '\n' : ', '}${c.value}` : c.value).slice(0, 20000));
        } else {
          stmts.push(
            env.DB
              .prepare('INSERT INTO reminders (id, user_id, contact_id, due_at, note, done_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6)')
              .bind(crypto.randomUUID(), user.id, row.id, c.at!, cleanNote(c.value), t),
          );
        }
      }
      for (const [fieldId, v] of set) {
        stmts.push(
          v.trim()
            ? env.DB
                .prepare(
                  `INSERT INTO field_values (contact_id, field_id, user_id, value, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                   ON CONFLICT(contact_id, field_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
                )
                .bind(row.id, fieldId, user.id, v, t)
            : env.DB.prepare('DELETE FROM field_values WHERE contact_id = ?1 AND field_id = ?2').bind(row.id, fieldId),
        );
      }
      await env.DB.batch(stmts);
      finish((c) => own.includes(c));
      await rememberMentions(env.DB, user.id, row.id, [...set].map(([id, v]) => ({ source: fieldSource(id), text: v }))).catch((e) => console.warn('mentions not recorded', e));
    });
  }

  // Google’s fields, always with the etag. If our copy was out of date, start again from Google’s.
  const card = changes.filter((c) => CARD_KINDS.has(c.kind));
  if (card.length) {
    await attempt(async () => {
      const write = async () => {
        const edit = cardEdit(row, account, card);
        if (!Object.keys(edit).length) return;
        const was = row;
        row = row.draft
          ? await saveDraft(env.DB, row, p.editDraft(JSON.parse(row.data_json ?? '{}'), edit), account.provider)
          : await saveFromProvider(env.DB, row, await p.update(ctx, cached(row), edit), account.provider);
        cardBefore = was;
        cardAfter = row;
      };
      try {
        await write();
      } catch (e) {
        if (!(e instanceof HttpError) || e.code !== 'conflict' || row.draft) throw e;
        row = await saveFromProvider(env.DB, row, await p.get(ctx, row.provider_contact_id), account.provider);
        await write();
      }
      finish((c) => card.includes(c));
    });
  }

  if (done.length) {
    await recordEdit(env.DB, p, user, {
      before: cardBefore,
      after: cardAfter,
      fields: { before: fieldsBefore, after: await fieldValues(env.DB, row.id) },
      sightings: seen,
      alone: true,
    });
  }

  for (const c of changes.filter((x) => x.kind === 'list')) {
    await attempt(async () => {
      const g = (JSON.parse(account.groups_json ?? '[]') as Group[]).find((x) => x.id === c.listId);
      if (!g) throw new HttpError(404, 'That list isn’t in this contact’s account.');
      if (isLocal(g.id)) await addLocal(env.DB, user.id, g.id, [row.id]).run();
      else if (row.draft) [row] = await setDraftMembership(env.DB, [row], g.id, true, account.provider);
      else {
        await p.modifyGroup(ctx, g.id, [row.provider_contact_id], []);
        row = (await refreshContacts(env, account, [row]))[0] ?? row;
      }
      finish((x) => x === c);
    });
  }

  // As with your fields: put our ID in Google’s hidden per-app data. If it fails, the next sync retries.
  if (!row.link_stamped && !row.draft && own.length) {
    try {
      row = await stampLink(env, env.DB, account, row);
    } catch (e) {
      console.warn('link stamp failed', row.id, e);
    }
  }
  const failed = error as HttpError | null;
  if (failed && !done.length) throw failed;
  return json({ contact: await contactPayload(env.DB, user, row, account), done, error: failed?.message ?? null });
};
