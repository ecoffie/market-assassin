/**
 * Token detail for the preview `trace_usage` event (#2970 eval): cached input and reasoning tokens as the provider
 * reports them. OpenAI / Groq Chat Completions: `prompt_tokens_details.cached_tokens` and
 * `completion_tokens_details.reasoning_tokens`. Absent = not reported (never 0): the field is simply left out.
 *
 * Trace only. llm_usage_log still records prompt + completion tokens (pricing cached / reasoning tokens there is
 * Data Core's step 1 of #2970 and a schema change).
 */
export interface UsageDetail { cached_tokens?: number; reasoning_tokens?: number }
export type StepUsage = { prompt_tokens?: number; completion_tokens?: number } & UsageDetail;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function usageDetail(u: unknown): UsageDetail {
  if (!u || typeof u !== 'object') return {};
  const o = u as { prompt_tokens_details?: { cached_tokens?: unknown }; completion_tokens_details?: { reasoning_tokens?: unknown } };
  const out: UsageDetail = {};
  const cached = num(o.prompt_tokens_details?.cached_tokens);
  const reasoning = num(o.completion_tokens_details?.reasoning_tokens);
  if (cached !== undefined) out.cached_tokens = cached;
  if (reasoning !== undefined) out.reasoning_tokens = reasoning;
  return out;
}

/** Sum two steps' usage (a multi-round planner turn). A detail is summed only when at least one side reported it. */
export function addStepUsage(a: StepUsage | null, raw: unknown): StepUsage {
  const r = (raw ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  const d = usageDetail(raw);
  const out: StepUsage = {
    prompt_tokens: (a?.prompt_tokens || 0) + (r.prompt_tokens || 0),
    completion_tokens: (a?.completion_tokens || 0) + (r.completion_tokens || 0),
  };
  if (a?.cached_tokens !== undefined || d.cached_tokens !== undefined) out.cached_tokens = (a?.cached_tokens || 0) + (d.cached_tokens || 0);
  if (a?.reasoning_tokens !== undefined || d.reasoning_tokens !== undefined) out.reasoning_tokens = (a?.reasoning_tokens || 0) + (d.reasoning_tokens || 0);
  return out;
}
