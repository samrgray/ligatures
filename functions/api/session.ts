import type { Data, Env, Group } from '../../lib/types';
import { json } from '../../lib/http';
import { featuresOff } from '../../lib/features';
import { accountsFor } from '../../lib/contacts';
import { canReadEmail, canSendEmail, googleConfigured } from '../../lib/providers/google';
import { macFor } from '../../lib/mac';
import { restorable } from '../../lib/restore';
import { undoableMove } from '../../lib/move';
import { provider } from '../../lib/providers';

const safeJson = (s: string | null) => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

export const onRequestGet: PagesFunction<Env, string, Data> = async ({ env, data }) => {
  const configured = googleConfigured(env);
  const user = data.user;
  // Google warns people about apps it hasn’t checked; say so before they get there.
  const unverified = env.GOOGLE_UNVERIFIED === 'true';
  if (!user) return json({ configured, unverified, user: null });

  const off = featuresOff(env);
  const accounts = await accountsFor(env.DB, user.id);
  const fields = (
    await env.DB.prepare('SELECT id, label, type, position, key, account_id AS accountId, list_id AS listId, list_name AS listName FROM field_defs WHERE user_id = ?1 ORDER BY position, created_at').bind(user.id).all()
  ).results;

  return json({
    configured,
    unverified,
    user: { id: user.id, name: user.display_name, prefs: safeJson(user.prefs) },
    accounts: accounts.map((a) => ({
      id: a.id,
      provider: a.provider,
      providerName: provider(a.provider).name,
      label: a.label,
      canEmail: !off.includes('gmail') && a.provider === 'google' && canSendEmail(a),
      canReadEmail: !off.includes('gmail') && a.provider === 'google' && canReadEmail(a),
      lastSyncedAt: a.last_synced_at,
      groups: JSON.parse(a.groups_json ?? '[]') as Group[],
    })),
    fields,
    // What moving between accounts added in Google, while it can be undone.
    moved: await undoableMove(env.DB, user.id),
    // The copy from just before a move, while it can be gone back to.
    restore: await restorable(env.DB, user.id),
    // Parts switched off on this server.
    off,
    // Signal, iMessage and texts from a Mac: “off” if this server has no relay for them.
    messages: !env.RELAY ? 'off' : (await macFor(env, user.id)) ? 'on' : 'none',
  });
};
