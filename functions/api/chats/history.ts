import type { Data, Env } from '../../../lib/types';
import { HttpError, json } from '../../../lib/http';
import { requireUser } from '../../../lib/session';
import { askMac, macFor, reachable } from '../../../lib/mac';

// GET /api/chats/history?contact=ID[&page=…]
//   → { connected, messages: [newest first], groups, targets, services, next }
// Recent Signal, iMessage and text messages with a contact, and the group chats
// they’re in with your latest message in each, live from your Mac. Nothing is stored.
type Target = { id: string; service: string; address: string; existing: boolean; chats?: string[] };

/**
 * Messages on a Mac can keep a thread each for iMessage, SMS and RCS with the same number. Beeper sends to
 * the number, whichever thread it’s given, and Messages picks the service, so they’re one choice here: the
 * latest, with every thread it stands for in `chats`. The Mac gives the latest first.
 */
function oneEach(targets: Target[]): Target[] {
  const out: Target[] = [];
  for (const t of targets) {
    const chat = t.existing ? [t.id.replace(/^chat /, '')] : [];
    const same = t.existing && t.service === 'imessage' && out.find((x) => x.existing && x.service === 'imessage' && x.address === t.address);
    if (same) same.chats!.push(...chat);
    else out.push({ ...t, chats: chat });
  }
  return out;
}

export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  const user = requireUser(data.user);
  const q = new URL(request.url).searchParams;
  const none = { messages: [], groups: [], targets: [], services: [], next: null };
  if (!env.RELAY || !(await macFor(env, user.id))) return json({ connected: false, ...none });
  const who = await reachable(env, user, q.get('contact') ?? '');
  if (!who.phones.length && !who.emails.length) return json({ connected: true, ...none });
  const page = q.get('page');
  if (page && page.length > 8000) throw new HttpError(400, 'Bad page.');
  const r = await askMac<{ targets: Target[] }>(env, user.id, 'history', { ...who, page });
  return json({ connected: true, ...r, targets: oneEach(r.targets) });
};
