import type { Data, Env } from '../../../lib/types';
import { HttpError, json, readJson } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { loadContact } from '../../../lib/contacts';
import { provider } from '../../../lib/providers';
import { askMac, e164 } from '../../../lib/mac';

const MOST = 30;

// POST /api/chats/start  { requestId, service, people: [{ contactId, phone? }], title?, text } → { status, chat }
// Starts a Signal or iMessage/text group with people in Ligatures, and sends the first message to it.
// `phone` picks one of the contact’s own numbers; without it, their mobile or first. The Mac sends nothing
// unless the group has exactly these people.
export const onRequestPost: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const b = await readJson<Record<string, unknown>>(request);
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const title = typeof b.title === 'string' ? b.title.trim().slice(0, 100) : '';
  if (!text) throw new HttpError(400, 'Write a message.');
  if (text.length > 10_000) throw new HttpError(400, 'That message is too long.');
  if (typeof b.requestId !== 'string' || !/^[\w-]{8,64}$/.test(b.requestId)) throw new HttpError(400, 'Bad request.');
  if (b.service !== 'signal' && b.service !== 'imessage') throw new HttpError(400, 'Choose Signal or iMessage.');
  const list = (Array.isArray(b.people) ? b.people : []) as { contactId?: unknown; phone?: unknown }[];
  if (list.length < 2) throw new HttpError(400, 'Choose at least two people.');
  if (list.length > MOST) throw new HttpError(400, `Choose at most ${MOST} people.`);
  const people = await Promise.all(
    list.map(async (p) => {
      const { row, account } = await loadContact(env.DB, user, String(p?.contactId ?? ''));
      const { phones } = provider(account.provider).toCard(JSON.parse(row.data_json ?? '{}'));
      const name = row.display_name || 'Someone';
      const usable = phones.filter((x) => e164(x.value));
      const wanted = p.phone == null ? (usable.find((x) => /mobile|cell|iphone/i.test(x.label)) ?? usable[0]) : usable.find((x) => e164(x.value) === e164(String(p.phone)));
      const phone = wanted && e164(wanted.value);
      if (!phone) throw new HttpError(400, `${name} has no phone number to use.`);
      return { name, phone };
    }),
  );
  return json(await askMac(env, user.id, 'start', { requestId: b.requestId, service: b.service, people, title, text }));
};
