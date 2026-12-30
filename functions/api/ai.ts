import type { Data, Env } from '../../lib/types';
import { json } from '../../lib/http';
import { requireUser } from '../../lib/session';
import { aiSettings } from '../../lib/ai';

// GET /api/ai → the AI services this deployment has keys for, the models each offers, and which
// is in use. Picking one is a setting: PATCH /api/prefs { set: { ai: { provider, model } } }.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ env, data }) => json(await aiSettings(env, requireUser(data.user)));
