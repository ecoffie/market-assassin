/**
 * Claude model IDs for the direct (non-chat) Claude calls: the one place they are named.
 *
 * Anthropic retired Claude Haiku 3.5 (2026-02-19), Claude Sonnet 4 and Claude Opus 4 (2026-06-15) and Claude Sonnet 4.5
 * (2026-11-30, Anthropic-operated platforms). A request naming one fails. The briefing fallbacks, the daily-alert tips,
 * the SAM green briefing and the admin briefing sender still named them, so each of those paths had silently stopped
 * producing Claude output. Every such call now takes its model from here (or an env override), and
 * `claude-models.unit.test.ts` keeps a retired ID from coming back.
 *
 * Tier for tier: Haiku → Haiku 5.5, Sonnet → Sonnet 5.5, Opus → Opus 5.5. Each costs the same or less per token than
 * the model it replaces (src/lib/llm/usage-cost.ts).
 */

/** Replacement for Claude Haiku 3.5: short, cheap fallbacks. */
export const CLAUDE_FAST_MODEL = 'claude-haiku-5-5';

/** Replacement for Claude Sonnet 4 / 4.5: JSON summaries and briefing analysis. */
export const CLAUDE_QUALITY_MODEL = 'claude-sonnet-5-5';

/** Replacement for Claude Opus 4: the premium briefing fallback. */
export const CLAUDE_PREMIUM_MODEL = 'claude-opus-5-5';

/** Claude model IDs (and aliases) this repo has used that no longer serve. */
export const RETIRED_CLAUDE_MODELS: readonly string[] = [
  'claude-3-5-haiku-latest',
  'claude-3-5-haiku-20241022',
  'claude-3-haiku-20240307',
  'claude-3-5-sonnet-latest',
  'claude-3-5-sonnet-20241022',
  'claude-3-5-sonnet-20240620',
  'claude-3-7-sonnet-latest',
  'claude-3-7-sonnet-20250219',
  'claude-3-opus-latest',
  'claude-3-opus-20240229',
  'claude-sonnet-4-0',
  'claude-sonnet-4-20250514',
  'claude-opus-4-0',
  'claude-opus-4-20250514',
  'claude-opus-4-1',
  'claude-opus-4-1-20250805',
  'claude-sonnet-4-5',
  'claude-sonnet-4-5-20250929',
];

/**
 * The 5.x models think by default, and thinking tokens count against `max_tokens`. A budget sized for an answer (500
 * tokens on the alert tips) could be spent thinking and return no text. So on a 5.x model the call asks for low
 * effort and gets fixed headroom on top of the caller's answer budget. This is the same shape as the repo's other
 * short Claude 5.x calls (evaluator, benchmark judge), which also leave thinking at its default and set effort.
 * Other models (an env override to an older, still-served model) get the caller's budget unchanged and no effort
 * field, since some of them reject it.
 */
export const CLAUDE_THINKING_HEADROOM = 2048;

export function isClaude5(model: string): boolean {
  return /^claude-(fable|mythos|opus|sonnet|haiku)-5(?:-|$)/i.test(model);
}

/** Request fields for a short, non-agentic Claude call: the token budget, plus low effort on a 5.x model. */
export function claudeShortCallParams(model: string, maxTokens: number): {
  max_tokens: number;
  output_config?: { effort: 'low' };
} {
  return isClaude5(model)
    ? { max_tokens: maxTokens + CLAUDE_THINKING_HEADROOM, output_config: { effort: 'low' } }
    : { max_tokens: maxTokens };
}

/** The answer text of a Messages response. With thinking on, content[0] can be a thinking block, not the text. */
export function claudeResponseText(content: ReadonlyArray<{ type: string; text?: string }> | undefined): string {
  return (content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('');
}

/**
 * An env override that still names a retired model is ignored (it would fail on every call); the replacement is used
 * instead. Any other value is honored.
 */
export function claudeModelFromEnv(value: string | undefined, fallback: string): string {
  const v = value?.trim();
  if (!v) return fallback;
  return RETIRED_CLAUDE_MODELS.includes(v) ? fallback : v;
}
