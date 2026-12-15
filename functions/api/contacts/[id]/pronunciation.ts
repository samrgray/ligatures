import type { Data, Env } from '../../../../lib/types';
import { HttpError, json, now, readJson } from '../../../../lib/http';
import { requireUser } from '../../../../lib/session';
import { loadContact, stampLink } from '../../../../lib/contacts';
import { contactPayload } from '../../../../lib/payload';

// A short recording of the contact’s name being said. Kept only in Ligatures, never sent to Google.
// The web app records WAV and the iPhone AAC (in an MP4 box), so either plays on both.

const TYPES = new Set(['audio/wav', 'audio/mp4']);
const MAX_BASE64 = 1_400_000; // about 1 MB: well over 15 seconds of either
const MAX_SECONDS = 15;

// GET /api/contacts/:id/pronunciation  → the audio itself.
export const onRequestGet: PagesFunction<Env, 'id', Data> = async ({ env, data, params }) => {
  const user = requireUser(data.user);
  const { row } = await loadContact(env.DB, user, String(params.id));
  const r = await env.DB.prepare('SELECT audio, type FROM pronunciations WHERE contact_id = ?1 AND user_id = ?2')
    .bind(row.id, user.id)
    .first<{ audio: string; type: string }>();
  if (!r) throw new HttpError(404, 'No recording.', 'no_recording');
  const bytes = Uint8Array.from(atob(r.audio), (c) => c.charCodeAt(0));
  // The apps ask with ?v=<when it was recorded>, so a new recording is a new URL.
  return new Response(bytes, { headers: { 'content-type': r.type, 'cache-control': 'private, max-age=31536000, immutable' } });
};

// PUT /api/contacts/:id/pronunciation  { audio (base64), type, seconds }
export const onRequestPut: PagesFunction<Env, 'id', Data> = async ({ request, env, data, params }) => {
  const user = requireUser(data.user);
  const body = await readJson<{ audio?: unknown; type?: unknown; seconds?: unknown }>(request);
  const type = typeof body.type === 'string' ? body.type.split(';')[0].trim().toLowerCase() : '';
  if (!TYPES.has(type)) throw new HttpError(400, 'Record as WAV or AAC.');
  const audio = typeof body.audio === 'string' ? body.audio.replace(/^data:[\w/+.-]+(;[^,]*)?;base64,/, '') : '';
  if (!audio || audio.length > MAX_BASE64 || !/^[A-Za-z0-9+/]+=*$/.test(audio)) throw new HttpError(400, 'That recording is too long or not readable.');
  const seconds = typeof body.seconds === 'number' && Number.isFinite(body.seconds) ? Math.min(MAX_SECONDS, Math.max(0, body.seconds)) : null;

  let { row, account } = await loadContact(env.DB, user, String(params.id));
  await env.DB.prepare(
    `INSERT INTO pronunciations (contact_id, user_id, audio, type, seconds, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(contact_id) DO UPDATE SET audio = excluded.audio, type = excluded.type, seconds = excluded.seconds, updated_at = excluded.updated_at`,
  )
    .bind(row.id, user.id, audio, type, seconds, now())
    .run();

  // As with your fields: put our ID in Google’s hidden per-app data so the link survives merges.
  let linkError: string | undefined;
  if (!row.link_stamped && !row.draft && !row.archived_at) {
    try {
      row = await stampLink(env, env.DB, account, row);
    } catch (e) {
      linkError = (e as Error).message;
    }
  }
  return json({ ...(await contactPayload(env.DB, user, row, account)), linkError });
};

// DELETE /api/contacts/:id/pronunciation
export const onRequestDelete: PagesFunction<Env, 'id', Data> = async ({ env, data, params }) => {
  const user = requireUser(data.user);
  const { row, account } = await loadContact(env.DB, user, String(params.id));
  await env.DB.prepare('DELETE FROM pronunciations WHERE contact_id = ?1 AND user_id = ?2').bind(row.id, user.id).run();
  return json(await contactPayload(env.DB, user, row, account));
};
