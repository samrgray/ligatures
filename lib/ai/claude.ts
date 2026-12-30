import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../types';
import { MAX_TOKENS, TIMEOUT_MS, aiError, parseAnswer, type Ai } from './types';

export function claude(env: Env): Ai {
  const name = 'Claude';
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined, timeout: TIMEOUT_MS, maxRetries: 0 });
  return {
    name,
    defaultModel: 'claude-haiku-5-5',
    async models() {
      const page = await client.models.list({ limit: 100 }, { timeout: 8_000 });
      return page.data.map((m) => ({ id: m.id, name: m.display_name }));
    },
    async readJson({ model, system, prompt, schema }) {
      let message;
      try {
        message = await client.beta.messages.create({
          model,
          max_tokens: MAX_TOKENS,
          system,
          messages: [{ role: 'user', content: prompt }],
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          // If a safety check declines a harmless note, Anthropic retries it on another Claude
          // model. The Haiku models don’t offer that.
          ...(model.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const }),
        });
      } catch (e) {
        if (!(e instanceof Anthropic.APIError)) throw e;
        // Never the note itself.
        console.error('Claude API error', e.status, e.type, e.requestID);
        if (e.type === 'billing_error' || /credit balance/i.test(e.message)) throw aiError.credit(name);
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw aiError.key(name);
        if (e instanceof Anthropic.APIConnectionTimeoutError) throw aiError.slow(name);
        if (e instanceof Anthropic.NotFoundError) throw aiError.model(name);
        if (e instanceof Anthropic.RateLimitError || e.status === 529) throw aiError.busy(name);
        throw aiError.failed(name);
      }
      if (message.stop_reason === 'max_tokens') throw aiError.tooLong();
      if (message.stop_reason !== 'end_turn') throw aiError.failed(name);
      return parseAnswer(name, message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''));
    },
  };
}
