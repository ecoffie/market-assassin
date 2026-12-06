/**
 * Pure token-usage normalization (no I/O), split out of usage-cost.ts so route modules can import it even where
 * tests mock usage-cost. usage-cost.ts re-exports everything here.
 */
/**
 * Normalized token usage. `prompt_tokens` is the WHOLE prompt. The cache counts are SUBSETS of it, and
 * `reasoning_tokens` is a subset of `completion_tokens`. Build it from a provider's raw usage object with
 * normalizeUsage() so the two providers' different conventions can never be mixed up:
 *   OpenAI     prompt_tokens includes prompt_tokens_details.cached_tokens; completion_tokens includes
 *              completion_tokens_details.reasoning_tokens (both billed inside their totals).
 *   Anthropic  input_tokens EXCLUDES cache_read_input_tokens and cache_creation_input_tokens (the total
 *              prompt is the sum of the three); thinking is billed inside output_tokens.
 * A count the provider did not report stays null/undefined: unknown, never 0.
 */
export type TokenUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** Prompt tokens served from the provider's prompt cache (billed at the cache-read price). */
  cached_input_tokens?: number | null;
  /** Prompt tokens written to the cache (Anthropic): 5-minute TTL, billed at 1.25x input. */
  cache_write_tokens?: number | null;
  /** Of cache_write_tokens, those written with the 1-hour TTL (billed at 2x input). */
  cache_write_1h_tokens?: number | null;
  /** Output tokens spent on reasoning/thinking (already inside completion_tokens; logged for visibility). */
  reasoning_tokens?: number | null;
};

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * Raw provider usage → TokenUsage. Detects the shape: Anthropic (`input_tokens` / `output_tokens`) or
 * OpenAI-compatible (`prompt_tokens` / `completion_tokens`; Groq and xAI share it). An already-normalized
 * object passes through. Returns undefined for no usage.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeUsage(raw: any): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if ('input_tokens' in raw || 'output_tokens' in raw) {
    const input = n(raw.input_tokens) ?? 0;
    const read = n(raw.cache_read_input_tokens);
    const write = n(raw.cache_creation_input_tokens);
    const write1h = n(raw.cache_creation?.ephemeral_1h_input_tokens);
    return {
      prompt_tokens: input + (read ?? 0) + (write ?? 0),
      completion_tokens: n(raw.output_tokens) ?? 0,
      cached_input_tokens: read,
      cache_write_tokens: write,
      cache_write_1h_tokens: write1h,
      reasoning_tokens: n(raw.output_tokens_details?.thinking_tokens),
    };
  }
  return {
    prompt_tokens: n(raw.prompt_tokens) ?? 0,
    completion_tokens: n(raw.completion_tokens) ?? 0,
    cached_input_tokens: n(raw.cached_input_tokens) ?? n(raw.prompt_tokens_details?.cached_tokens),
    cache_write_tokens: n(raw.cache_write_tokens),
    cache_write_1h_tokens: n(raw.cache_write_1h_tokens),
    reasoning_tokens: n(raw.reasoning_tokens) ?? n(raw.completion_tokens_details?.reasoning_tokens),
  };
}

/** Sum two usages (multi-round calls). A count either side reported is kept; unknown + unknown stays unknown. */
export function addUsage(a: TokenUsage | undefined | null, b: TokenUsage | undefined | null): TokenUsage | undefined {
  if (!a) return b ?? undefined;
  if (!b) return a;
  const add = (x?: number | null, y?: number | null) => (x == null && y == null ? null : (x ?? 0) + (y ?? 0));
  return {
    prompt_tokens: (a.prompt_tokens || 0) + (b.prompt_tokens || 0),
    completion_tokens: (a.completion_tokens || 0) + (b.completion_tokens || 0),
    cached_input_tokens: add(a.cached_input_tokens, b.cached_input_tokens),
    cache_write_tokens: add(a.cache_write_tokens, b.cache_write_tokens),
    cache_write_1h_tokens: add(a.cache_write_1h_tokens, b.cache_write_1h_tokens),
    reasoning_tokens: add(a.reasoning_tokens, b.reasoning_tokens),
  };
}

