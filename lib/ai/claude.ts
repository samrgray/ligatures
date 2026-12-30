import type { Env } from '../types';
import { MAX_TOKENS, TIMEOUT_MS, aiError, parseAnswer, type Ai } from './types';

interface Message {
  stop_reason?: string;
  content?: { type: string; text?: string }[];
}

/**
 * Claude’s Messages API, with plain fetch: Cloudflare Pages deploys this repo without installing
 * packages, so nothing the server uses can come from npm.
 */
export function claude(env: Env): Ai {
  const name = 'Claude';
  const base = env.ANTHROPIC_BASE_URL?.trim().replace(/\/+$/, '') || 'https://api.anthropic.com';
  const headers = { authorization: `Bearer ${env.ANTHROPIC_API_KEY}`, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' };
  const call = async (path: string, timeout: number, body?: unknown, beta?: string): Promise<unknown> => {
    let res: Response;
    let text: string;
    try {
      res = await fetch(base + path, {
        method: body ? 'POST' : 'GET', headers: beta ? { ...headers, 'anthropic-beta': beta } : headers,
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch {
      throw aiError.slow(name);
    }
    if (res.ok) return parseAnswer(name, text);
    let type = '';
    let message = '';
    try {
      const e = (JSON.parse(text) as { error?: { type?: string; message?: string } }).error;
      type = e?.type ?? '';
      message = e?.message ?? '';
    } catch {
      /* not JSON: the status says enough */
    }
    // Never the note itself.
    console.error('Claude API error', res.status, type, res.headers.get('request-id'));
    if (type === 'billing_error' || /credit balance/i.test(message)) throw aiError.credit(name);
    if (res.status === 401 || res.status === 403) throw aiError.key(name);
    if (res.status === 404) throw aiError.model(name);
    if (res.status === 429 || res.status === 529 || res.status === 503) throw aiError.busy(name);
    throw aiError.failed(name);
  };

  return {
    name,
    defaultModel: 'claude-haiku-5-5',
    async models() {
      const r = (await call('/v1/models?limit=100', 8_000)) as { data?: { id: string; display_name?: string }[] };
      return (r.data ?? []).map((m) => ({ id: m.id, name: m.display_name || m.id }));
    },
    async readJson({ model, system, prompt, schema }) {
      // If a safety check declines a harmless note, Anthropic retries it on another Claude
      // model. The Haiku models don’t offer that.
      const retry = !model.includes('haiku');
      const message = (await call(
        '/v1/messages',
        TIMEOUT_MS,
        {
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: 'user', content: prompt }],
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          ...(retry ? { fallbacks: 'default' } : {}),
        },
        retry ? 'server-side-fallback-2026-07-01' : undefined,
      )) as Message;
      if (message.stop_reason === 'max_tokens') throw aiError.tooLong();
      if (message.stop_reason !== 'end_turn') throw aiError.failed(name);
      return parseAnswer(name, (message.content ?? []).flatMap((b) => (b.type === 'text' ? [b.text ?? ''] : [])).join(''));
    },
  };
}
