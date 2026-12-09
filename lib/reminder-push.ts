// Sends reminders that have come due as push notifications. Run every minute by the
// ligature-reminders Worker (workers/reminders), since Pages Functions can’t run on a schedule.
import type { Env } from './types';
import { ensureSchema } from './schema';
import { pushConfigured, sendPush } from './apns';

/** How late a reminder can still go out (if the job was down, say). */
const GRACE = 60 * 60 * 1000;
const STATUS_KEY = 'push_status';

interface DueRow {
  id: string;
  user_id: string;
  contact_id: string;
  note: string;
  display_name: string | null;
}

export async function sendDueReminders(env: Env): Promise<{ sent: number; failed: number; error?: string }> {
  await ensureSchema(env.DB);
  const t = Date.now();
  if (!pushConfigured(env)) {
    await setStatus(env, { at: t, ok: false, error: 'APNs key not set' });
    return { sent: 0, failed: 0, error: 'APNs key not set' };
  }
  const due = (
    await env.DB
      .prepare(
        `SELECT r.id, r.user_id, r.contact_id, r.note, c.display_name FROM reminders r
         JOIN contacts c ON c.id = r.contact_id
         WHERE r.done_at IS NULL AND r.sent_at IS NULL AND r.due_at <= ?1 AND r.due_at > ?2
         ORDER BY r.due_at LIMIT 100`,
      )
      .bind(t, t - GRACE)
      .all<DueRow>()
  ).results;

  let sent = 0;
  let failed = 0;
  let error: string | undefined;
  const devicesOf = new Map<string, { token: string; env: string }[]>();
  for (const r of due) {
    // Claim it first, so an overlapping run can’t send it twice.
    const claim = await env.DB.prepare('UPDATE reminders SET sent_at = ?2 WHERE id = ?1 AND sent_at IS NULL').bind(r.id, t).run();
    if (!claim.meta.changes) continue;
    let devices = devicesOf.get(r.user_id);
    if (!devices) {
      devices = (await env.DB.prepare('SELECT token, env FROM devices WHERE user_id = ?1').bind(r.user_id).all<{ token: string; env: string }>()).results;
      devicesOf.set(r.user_id, devices);
    }
    const payload = {
      aps: {
        alert: { title: r.display_name || 'Reminder', body: r.note || 'Reminder' },
        sound: 'default',
        'thread-id': r.contact_id,
        // Done and Snooze buttons, set up by the app.
        category: 'REMINDER',
      },
      contactId: r.contact_id,
      reminderId: r.id,
    };
    let delivered = false;
    let retry = false;
    for (const d of devices) {
      try {
        const res = await sendPush(env, d, payload, { collapseId: r.id });
        if (res.ok) delivered = true;
        else {
          error = `${res.status} ${res.reason ?? ''}`.trim();
          if (res.gone) await env.DB.prepare('DELETE FROM devices WHERE token = ?1').bind(d.token).run();
          else retry = true;
        }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        retry = true;
      }
    }
    if (delivered) sent++;
    else if (retry) {
      failed++;
      // Try again next minute (until it’s past the grace period).
      await env.DB.prepare('UPDATE reminders SET sent_at = NULL WHERE id = ?1').bind(r.id).run();
    }
  }
  const before = await getStatus(env);
  // “verified”: APNs has taken a push sent with this key, so the key works.
  const verified = sent > 0 ? env.APNS_KEY_ID : before?.verified;
  await setStatus(env, { at: t, ok: !error || sent > 0, error, verified });
  return { sent, failed, error };
}

interface PushStatus {
  at: number;
  ok: boolean;
  error?: string;
  verified?: string;
}

async function getStatus(env: Env): Promise<PushStatus | null> {
  const row = await env.DB.prepare('SELECT value FROM meta WHERE key = ?1').bind(STATUS_KEY).first<{ value: string }>();
  try {
    return row ? (JSON.parse(row.value) as PushStatus) : null;
  } catch {
    return null;
  }
}

async function setStatus(env: Env, s: PushStatus) {
  await env.DB
    .prepare(`INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(STATUS_KEY, JSON.stringify(s))
    .run();
}

/** Whether the server is sending reminders: the job ran in the last few minutes, APNs has
 *  accepted a push with the current key, and nothing has failed since. */
export async function pushWorking(env: Env): Promise<boolean> {
  const s = await getStatus(env);
  return !!s && s.ok && !!s.verified && Date.now() - s.at < 5 * 60 * 1000;
}
