import type { Env } from '../types';
import { MAX_TOKENS, TIMEOUT_MS, aiError, parseAnswer, type Ai } from './types';

interface Completion {
  choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[];
}

/**
 * OpenAI, or, with OPENAI_BASE_URL, any service that speaks its chat completions API. Plain
 * fetch, so nothing here is tied to OpenAI’s own library.
 */
export function openai(env: Env): Ai {
  const custom = env.OPENAI_BASE_URL?.trim().replace(/\/+$/, '');
  const name = custom ? new URL(custom).hostname : 'OpenAI';
  const headers = { authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' };
  const call = async (path: string, timeout: number, body?: unknown): Promise<unknown> => {
    let res: Response;
    let text: string;
    try {
      res = await fetch(`${custom || 'https://api.openai.com/v1'}${path}`, {
        method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch {
      throw aiError.slow(name);
    }
    if (res.ok) return parseAnswer(name, text);
    let code = '';
    try {
      const e = (JSON.parse(text) as { error?: { code?: string; type?: string } }).error;
      code = e?.code || e?.type || '';
    } catch {
      /* not JSON: the status says enough */
    }
    // Never the note itself.
    console.error(`${name} API error`, res.status, code, res.headers.get('x-request-id'));
    if (code === 'insufficient_quota' || res.status === 402) throw aiError.credit(name);
    if (res.status === 401 || res.status === 403) throw aiError.key(name);
    if (res.status === 404) throw aiError.model(name);
    if (res.status === 429 || res.status === 503) throw aiError.busy(name);
    throw aiError.failed(name);
  };

  return {
    name,
    defaultModel: 'gpt-6-luna',
    async models() {
      const r = (await call('/models', 8_000)) as { data?: { id: string; created?: number }[] };
      return (r.data ?? [])
        // OpenAI lists everything it has; keep the ones that read and write text.
        .filter((m) => custom || (/^gpt-\d/.test(m.id) && !/audio|image|realtime|transcribe|tts|search|instruct|codex/.test(m.id)))
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
        .map((m) => ({ id: m.id, name: m.id }));
    },
    async readJson({ model, system, prompt, schema }) {
      const r = (await call('/chat/completions', TIMEOUT_MS, {
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        response_format: { type: 'json_schema', json_schema: { name: 'updates', strict: true, schema } },
        // OpenAI’s own spelling and extras; other services know the older max_tokens.
        ...(custom ? { max_tokens: MAX_TOKENS } : { max_completion_tokens: MAX_TOKENS, store: false }),
      })) as Completion;
      const choice = r.choices?.[0];
      if (choice?.finish_reason === 'length') throw aiError.tooLong();
      if (!choice?.message?.content || choice.message.refusal || choice.finish_reason === 'content_filter') throw aiError.failed(name);
      return parseAnswer(name, choice.message.content);
    },
  };
}
