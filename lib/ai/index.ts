import type { Env, UserRow } from '../types';
import { requireFeature } from '../features';
import { HttpError } from '../http';
import type { Ai, AiModel } from './types';
import { claude } from './claude';
import { openai } from './openai';

/** The AI services Ligatures can use. To add one: a file like claude.ts, and a line here. */
const SERVICES: Record<string, { title: string; key: (env: Env) => string | undefined; make: (env: Env) => Ai }> = {
  claude: { title: 'Claude', key: (env) => env.ANTHROPIC_API_KEY, make: claude },
  openai: { title: 'OpenAI', key: (env) => env.OPENAI_API_KEY, make: openai },
};

/** What’s picked in Settings (prefs.ai = { provider, model: { [provider]: id } }), if anything. */
function picked(user: UserRow): { provider: string; model: Record<string, string> } {
  try {
    const ai = JSON.parse(user.prefs || '{}')?.ai;
    const model = Object.fromEntries(Object.entries(ai?.model ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''));
    return { provider: typeof ai?.provider === 'string' ? ai.provider : '', model };
  } catch {
    return { provider: '', model: {} };
  }
}

/** The service in use: the one picked if it has a key, otherwise the first that does. */
function current(env: Env, user: UserRow): string | null {
  const p = picked(user).provider;
  if (SERVICES[p]?.key(env)) return p;
  return Object.keys(SERVICES).find((id) => SERVICES[id].key(env)) ?? null;
}

export function aiFor(env: Env, user: UserRow): { ai: Ai; model: string } {
  requireFeature(env, 'ai');
  const id = current(env, user);
  if (!id) throw new HttpError(503, 'Log Updates needs an AI service. Add ANTHROPIC_API_KEY or OPENAI_API_KEY in Cloudflare, redeploy, then try again.', 'no_ai');
  const ai = SERVICES[id].make(env);
  return { ai, model: picked(user).model[id] || ai.defaultModel };
}

export interface AiService {
  id: string;
  name: string;
  /** Has a key. */
  ready: boolean;
  model: string;
  models: AiModel[];
}

/** Every service, the models its key can use, and what’s picked, for Settings. */
export async function aiSettings(env: Env, user: UserRow): Promise<{ provider: string | null; services: AiService[]; chosen: Record<string, string> }> {
  requireFeature(env, 'ai');
  const model = picked(user).model;
  const services = await Promise.all(
    Object.entries(SERVICES).map(async ([id, s]): Promise<AiService> => {
      const ready = Boolean(s.key(env));
      if (!ready) return { id, name: s.title, ready, model: '', models: [] };
      const ai = s.make(env);
      const now = model[id] || ai.defaultModel;
      let models: AiModel[] = [];
      try {
        models = await ai.models();
      } catch (e) {
        console.warn(`${ai.name} models not listed`, (e as Error).message);
      }
      // Always offer the one in use and the low-cost one, even if the list didn’t load.
      for (const m of [ai.defaultModel, now]) if (!models.some((x) => x.id === m)) models.push({ id: m, name: m });
      return { id, name: ai.name, ready, model: now, models };
    }),
  );
  // `chosen`: models picked so far, to keep when changing one.
  return { provider: current(env, user), services, chosen: model };
}
