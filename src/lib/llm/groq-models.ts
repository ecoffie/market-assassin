/**
 * Groq model IDs: the one place they are named.
 *
 * Groq shut down `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` on 2026-08-16 (console.groq.com/docs/deprecations;
 * production 404 recorded in tasks/ask-mindy-b2-release-candidate-2026-11-14.md). Groq's listed replacements are
 * `openai/gpt-oss-20b` (for the 8B) and `openai/gpt-oss-120b` (for the 70B). Every Groq call takes its model from here
 * (or an env override), so a future retirement is a one-line change and `groq-models.unit.test.ts` keeps a retired ID
 * from coming back.
 */

import { allowedOrDefault } from './model-makers';

/** Replacement for the retired llama-3.1-8b-instant: short, cheap classification and query generation. */
export const GROQ_FAST_MODEL = 'openai/gpt-oss-20b';

/** Replacement for the retired llama-3.3-70b-versatile: extraction, drafting and JSON summaries. */
export const GROQ_LARGE_MODEL = 'openai/gpt-oss-120b';

/** Groq model IDs that no longer serve. A call to one returns 404. */
export const RETIRED_GROQ_MODELS: readonly string[] = ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile'];

/**
 * gpt-oss models reason before they answer, and the reasoning tokens count against `max_tokens`. A budget sized for
 * a Llama answer (100–200 tokens on some calls) could be spent on reasoning and return empty content. So on gpt-oss:
 * reasoning effort is `low`, and the caller's answer budget gets fixed headroom on top. Other models get the caller's
 * budget unchanged.
 */
export const GPT_OSS_REASONING_HEADROOM = 1024;

export function isGptOss(model: string): boolean {
  return /gpt-oss/i.test(model);
}

/** Request fields for a Groq chat completion: the token budget, plus low reasoning effort on gpt-oss. */
export function groqChatParams(model: string, maxTokens: number): { max_tokens: number; reasoning_effort?: 'low' } {
  return isGptOss(model)
    ? { max_tokens: maxTokens + GPT_OSS_REASONING_HEADROOM, reasoning_effort: 'low' }
    : { max_tokens: maxTokens };
}

/**
 * Groq tokens-per-minute limit per model (console.groq.com/docs/rate-limits, read 2026-12-13: gpt-oss-120b and
 * gpt-oss-20b are 8K TPM). One request larger than this is refused with 413 before it runs (daily briefings,
 * 2026-12-11: ~21.8K tokens), so a caller skips Groq for it. A model not listed has no known limit: it is called.
 */
export const GROQ_TPM_LIMITS: Readonly<Record<string, number>> = {
  [GROQ_LARGE_MODEL]: 8_000,
  [GROQ_FAST_MODEL]: 8_000,
};

/**
 * An env override that still names a retired model is ignored (it would 404 on every call); the replacement is used
 * instead. Any other value is honored.
 */
export function groqModelFromEnv(value: string | undefined, fallback: string): string {
  const v = value?.trim();
  if (!v) return fallback;
  if (RETIRED_GROQ_MODELS.includes(v)) return fallback;
  // Allowed makers only (model-makers.ts): a Chinese-origin or unrecognized model on Groq is refused, fail closed.
  return allowedOrDefault(v, fallback, 'Groq model override');
}
