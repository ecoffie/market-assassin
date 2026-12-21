/**
 * Model callers for the extraction eval. Every candidate is reached through an
 * OpenAI-compatible chat-completions endpoint (Groq, OpenAI, OpenRouter, Together,
 * Fireworks, a local Ollama or vLLM server), so one code path measures them all.
 *
 * Each call records its time, token counts and cost. Cost is null whenever the model's
 * price or the provider's token count is missing: unknown is never zero.
 */
import type { ExtractionModelCall } from '@/lib/proposal/compliance-matrix';
import type { CallStat } from './score';

export interface ModelSpec {
  /** Name used in reports, e.g. "groq/llama-3.1-8b-instant". */
  id: string;
  /** Chat-completions base URL, ending before /chat/completions. */
  base_url: string;
  /** Model name the endpoint expects. */
  model: string;
  /** Name of the env var holding the key. Omit for a local server with no auth. */
  api_key_env?: string;
  /** USD per 1M tokens. null = unknown, which makes cost unknown. */
  price_in_per_m: number | null;
  price_out_per_m: number | null;
  /** Where the price came from and when, so a stale price is visible. */
  price_source?: string;
  /** Send response_format json_object (default true). Some local servers reject it. */
  json_mode?: boolean;
  /** Extra body fields the endpoint needs, e.g. {"reasoning_effort": "low"}. */
  extra_body?: Record<string, unknown>;
  /** Per-call timeout (default 120s). */
  timeout_ms?: number;
  /**
   * This model's output token limit, replacing the request's. For reasoning models, whose reasoning tokens count against
   * the same limit: muse-glimmer at effort "high" spent all 4000 and was cut off mid-JSON. Omit to keep the request's.
   */
  max_tokens?: number;
}

/** The output limit a call actually sends: the spec's own `max_tokens`, else the request's. One rule for every reader. */
export function effectiveMaxTokens(m: Pick<ModelSpec, 'max_tokens'>, requested: number): number {
  return m.max_tokens ?? requested;
}

export function validateModelSpec(m: ModelSpec): string[] {
  const errors: string[] = [];
  if (!m.id) errors.push('id is required');
  if (!/^https?:\/\//.test(m.base_url || '')) errors.push(`${m.id}: base_url must start with http(s)://`);
  if (!m.model) errors.push(`${m.id}: model is required`);
  for (const k of ['price_in_per_m', 'price_out_per_m'] as const) {
    const v = m[k];
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) errors.push(`${m.id}: ${k} must be a non-negative number or null`);
  }
  if (m.max_tokens !== undefined && !(Number.isInteger(m.max_tokens) && m.max_tokens > 0)) errors.push(`${m.id}: max_tokens must be a positive integer`);
  return errors;
}

/** Zero prompt and zero completion tokens is a provider that did not count, not a free call: nothing was measured. */
export function callCost(m: ModelSpec, inputTokens: number | null, outputTokens: number | null): number | null {
  if (m.price_in_per_m === null || m.price_out_per_m === null || inputTokens === null || outputTokens === null) return null;
  if (inputTokens + outputTokens === 0) return null;
  return (inputTokens * m.price_in_per_m + outputTokens * m.price_out_per_m) / 1_000_000;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

interface ChatResponse {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
}

const tokenCount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * An ExtractionModelCall bound to one model, plus the stats of every call it made.
 * A failed call throws (the extractor then marks that window failed) and is still
 * recorded, so a model that errors is visible in the report rather than looking fast.
 * `settle()` resolves once every call sent so far has finished, including calls the
 * extractor abandoned at its deadline.
 */
export function openAiCompatibleCaller(
  m: ModelSpec,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now: () => number = () => Date.now(),
): { call: ExtractionModelCall; stats: CallStat[]; settle: () => Promise<void> } {
  const stats: CallStat[] = [];
  const pending = new Set<Promise<unknown>>();
  const key = m.api_key_env ? env[m.api_key_env] : undefined;
  if (m.api_key_env && !key) throw new Error(`${m.id}: ${m.api_key_env} is not set`);
  const url = `${m.base_url.replace(/\/+$/, '')}/chat/completions`;
  const run: ExtractionModelCall = async (req) => {
    const t0 = now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), m.timeout_ms ?? 120_000);
    // Exactly one stat per call: set once a stat is pushed, so the catch does not add a second one.
    let recorded = false;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({
          model: m.model,
          // An empty system prompt is left out: some checks send only a user message (notice-verify).
          messages: [
            ...(req.system ? [{ role: 'system', content: req.system }] : []),
            { role: 'user', content: req.user },
          ],
          max_tokens: effectiveMaxTokens(m, req.maxTokens),
          temperature: req.temperature,
          ...(m.json_mode === false ? {} : { response_format: { type: 'json_object' } }),
          ...(m.extra_body ?? {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        throw new Error(`${m.id}: HTTP ${res.status} ${body}`);
      }
      const data = (await res.json()) as ChatResponse;
      const text = data.choices?.[0]?.message?.content ?? '';
      const reportedIn = tokenCount(data.usage?.prompt_tokens);
      const reportedOut = tokenCount(data.usage?.completion_tokens);
      const counted = (reportedIn ?? 0) + (reportedOut ?? 0) > 0;
      const input = counted ? reportedIn : null;
      const output = counted ? reportedOut : null;
      // The tokens were spent either way, so a cut-off call keeps its cost; the caller decides the reply is not an answer.
      const cutOff = data.choices?.[0]?.finish_reason === 'length';
      stats.push({ ms: now() - t0, input_tokens: input, output_tokens: output, cost_usd: callCost(m, input, output), ok: !!text, ...(cutOff ? { cut_off: true } : {}) });
      // A call with no text still failed (ok: false, counted in calls_failed), but its measured tokens and cost are kept.
      recorded = true;
      // A reasoning model can spend the whole limit on reasoning and return no content: a cut-off, not an empty response.
      if (!text) throw new Error(cutOff ? `${m.id}: cut off at the output limit with no reply` : `${m.id}: empty response`);
      return { text, model: m.id };
    } catch (err) {
      if (!recorded) stats.push({ ms: now() - t0, input_tokens: null, output_tokens: null, cost_usd: null, ok: false });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
  // The extractor stops waiting at its deadline, but a call already sent keeps running
  // and is billed. Track it so the runner can wait and charge it to the right case.
  const call: ExtractionModelCall = (req) => {
    const p = run(req);
    pending.add(p);
    const done = () => { pending.delete(p); };
    p.then(done, done);
    return p;
  };
  const settle = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  return { call, stats, settle };
}
