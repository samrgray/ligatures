import { HttpError } from '../http';

/**
 * An AI service. The rest of the app only knows this interface, so changing services is a
 * setting (see index.ts), and adding one is a new file here.
 */
export interface Ai {
  /** What people know it as: “Claude”, “OpenAI”. */
  name: string;
  /** Used until another is picked in Settings: the service’s low-cost model. */
  defaultModel: string;
  /** Answer the prompt with JSON that fits the schema. Callers still check what comes back. */
  readJson(ask: { model: string; system: string; prompt: string; schema: Record<string, unknown> }): Promise<unknown>;
  /** The models this key can use, for the picker in Settings. */
  models(): Promise<AiModel[]>;
}

export interface AiModel {
  id: string;
  name: string;
}

export const MAX_TOKENS = 16_000;
/** The apps give up after 60 seconds, so answer before that. */
export const TIMEOUT_MS = 50_000;

/** What went wrong, in words, the same whichever service it was. */
export const aiError = {
  key: (name: string) => new HttpError(502, `${name} didn’t accept the API key. Check it in Cloudflare.`, 'ai_key'),
  credit: (name: string) => new HttpError(502, `Your ${name} API credit has run out. Check billing with ${name}.`, 'ai_credit'),
  model: (name: string) => new HttpError(502, `${name} doesn’t have the model picked in Settings. Pick another.`, 'ai_model'),
  busy: (name: string) => new HttpError(503, `${name} is busy. Try again in a minute.`, 'ai_busy'),
  slow: (name: string) => new HttpError(504, `${name} took too long to answer. Try again.`, 'ai_busy'),
  tooLong: () => new HttpError(400, 'That’s a lot at once. Try fewer people at a time.'),
  failed: (name: string) => new HttpError(502, `${name} couldn’t read that just now. Try again, or word it differently.`, 'ai_error'),
};

export function parseAnswer(name: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw aiError.failed(name);
  }
}
