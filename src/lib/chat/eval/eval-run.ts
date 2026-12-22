/**
 * #2970 eval runner core: one item = one suite prompt answered under one staging model config. Joins the suite's
 * DETERMINISTIC grade (run first, always) with the turn's cost (from the preview `trace_usage` event) and timing, and
 * compares a candidate run with a baseline run of the same items. Pure: no network, no model calls.
 *
 * Pass rule (#2970 §3): a candidate passes only with NO scenario regression vs the baseline (a missing, errored or
 * fallback-answered item counts as a regression) AND median time to first answer token ≤ baseline + 1.5 s.
 */
import { costOf, hasTokens } from '@/lib/llm/usage-cost';
import { normalizeUsage } from '@/lib/llm/usage-normalize';
import { aggregateCrossesTier } from '@/lib/evals/inapp-arm';
import { RESEARCH_ENGINE_NOTICE } from './longest-output';

export type SuiteName = 'r10' | 'competition' | 'benchmark';

export interface TurnUsage {
  /** Steps that used tokens but priced at $0 (a model missing from the price table): the turn's cost is partial. */
  unpriced_steps?: number;
  planner_model: string | null;
  answer_model: string | null;
  answer_provider: string | null;
  /** True when the answer came from a fallback model, not the config's primary. */
  fallback: boolean;
  /** True when a planner attempt failed and another planner (e.g. gpt-4o on a Claude arm) planned the turn. */
  planner_fallback: boolean;
  prompt_tokens: number;
  completion_tokens: number;
  /** Summed over steps that reported it; null when no step reported it (unknown, never 0). */
  cached_tokens: number | null;
  reasoning_tokens: number | null;
  /** Priced by usage-cost.ts costOf (#2971): cached input at the cache-read rate, cache writes at 1.25x / 2x input. */
  cost_usd: number;
  /** No trace_usage event reached the runner (tracing off, or the turn failed before the answer step). */
  missing: boolean;
}

type StepIn = { provider?: unknown; model?: unknown; usage?: unknown; fallback?: unknown; requests?: unknown };

const has = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Price one turn from its `trace_usage` event(s) (the last one wins: it is the turn's final report). */
export function turnUsage(events: ReadonlyArray<Record<string, unknown>>): TurnUsage {
  const e = events.length ? events[events.length - 1] : null;
  const empty: TurnUsage = { planner_model: null, answer_model: null, answer_provider: null, fallback: false, planner_fallback: false, prompt_tokens: 0, completion_tokens: 0, cached_tokens: null, reasoning_tokens: null, cost_usd: 0, missing: true };
  if (!e) return empty;
  const steps = [e.planner as StepIn | null, e.answer as StepIn | null].filter((s): s is StepIn => !!s && typeof s === 'object');
  let cached: number | null = null, reasoning: number | null = null, cost = 0, pIn = 0, pOut = 0, unpriced = 0;
  // Every turn has an answer step; one that is absent from the report (e.g. every answer attempt failed without
  // reporting usage) leaves the turn's cost partial, never complete.
  if (!e.answer || typeof e.answer !== 'object') unpriced++;
  // Only a research turn is known to report a SUM of several requests. A standard-chat step carries no request list
  // and is priced as reported (Codex on #3590): usually one request; a multi-round planner sum above a long-context
  // threshold can still be overstated, a known limit until the standard path sends per-request usage.
  const summed = Array.isArray(e.notices) && e.notices.includes(RESEARCH_ENGINE_NOTICE);
  for (const s of steps) {
    // The route sends normalized TokenUsage (#2971); normalizeUsage also accepts a raw provider object.
    const u = normalizeUsage(s.usage);
    // A step that ran but reported no usage leaves the turn's cost partial: count it unpriced.
    if (!u || (u.prompt_tokens || 0) + (u.completion_tokens || 0) === 0) { unpriced++; continue; } // no usage or `usage: {}`
    pIn += u.prompt_tokens || 0; pOut += u.completion_tokens || 0;
    if (has(u.cached_input_tokens)) cached = (cached ?? 0) + u.cached_input_tokens;
    if (has(u.reasoning_tokens)) reasoning = (reasoning ?? 0) + u.reasoning_tokens;
    const model = typeof s.model === 'string' ? s.model : undefined;
    // A research answer reports the SUM of its model requests, plus each request's own usage in `requests` (sent only
    // when every request reported). A long-context tier (Haiku 5.5 above 100k prompt tokens) bills each request by its
    // own size, so the sum is priced request by request; a research sum over the tier with no per-request list is unpriced,
    // never charged at the long rate (it overstated research cost about 5x on the Dec 16 run).
    // Every entry must carry tokens: an empty or unrecognised entry is unknown usage, never a $0 request (Neon on #3590).
    const reqs = Array.isArray(s.requests) && s.requests.length ? s.requests.map((r) => normalizeUsage(r) ?? undefined) : null;
    let c: number;
    if (reqs && reqs.every((r) => hasTokens(r))) c = reqs.reduce((sum, r) => sum + costOf(model, r), 0);
    else if (summed && model && aggregateCrossesTier(model, u)) { unpriced++; continue; }
    else c = costOf(model, u);
    if ((u.prompt_tokens || 0) + (u.completion_tokens || 0) > 0 && !(c > 0)) unpriced++;
    cost += c;
  }
  const planner = e.planner as StepIn | null;
  const answer = e.answer as StepIn | null;
  return {
    planner_model: typeof planner?.model === 'string' ? planner.model : null,
    answer_model: typeof answer?.model === 'string' && answer.model ? answer.model : null,
    answer_provider: typeof answer?.provider === 'string' && answer.provider ? answer.provider : null,
    fallback: answer?.fallback === true,
    planner_fallback: e.planner_fallback === true,
    prompt_tokens: pIn, completion_tokens: pOut, cached_tokens: cached, reasoning_tokens: reasoning,
    cost_usd: Number(cost.toFixed(6)), missing: false, unpriced_steps: unpriced,
  };
}

export interface EvalItem {
  id: string;
  suite: SuiteName;
  /** Deterministic score: r10 pass 2 / partial 1 / fail 0; competition and benchmark pass 1 / fail 0. */
  score: number;
  max: number;
  label: string;
  failures: string[];
  error: string | null;
  ttft_ms: number | null;
  total_ms: number | null;
  usage: TurnUsage;
  /** Judge outcome for benchmark items (run only after the deterministic grade): null = not run. */
  judge: 'pass' | 'fail' | 'error' | null;
}

export function r10Score(verdict: string): { score: number; max: number } {
  return { score: verdict === 'pass' ? 2 : verdict === 'partial' ? 1 : 0, max: 2 };
}

/** Provider family of a model id, for the judge rule (the judge must be another family than every answer model). */
export function modelFamily(model: string | null | undefined): 'openai' | 'anthropic' | 'groq' | 'other' | null {
  if (!model) return null;
  if (/^claude/i.test(model)) return 'anthropic';
  if (/^(gpt|o\d|chatgpt)/i.test(model)) return 'openai';
  if (/^(llama|openai\/gpt-oss|mixtral|gemma)/i.test(model)) return 'groq';
  return 'other';
}

export function judgeFamilyConflict(judgeModel: string, answerModels: ReadonlyArray<string | null>): string | null {
  const jf = modelFamily(judgeModel);
  const clash = answerModels.filter((m) => m && modelFamily(m) === jf);
  return clash.length ? `judge ${judgeModel} is the same family (${jf}) as answer model ${clash[0]}` : null;
}

const quantile = (xs: number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

export interface RunSummary {
  config: string;
  items: number;
  quality: { score: number; max: number; pct: number | null };
  cost: { total_usd: number; per_item_usd: number | null };
  tokens: { prompt: number; completion: number; cached: number | null; reasoning: number | null };
  ttft_ms: { p50: number | null; p95: number | null; missing: number };
  errors: number;
  fallbacks: number;
  untraced: number;
}

export function summarize(config: string, items: readonly EvalItem[]): RunSummary {
  const score = items.reduce((a, i) => a + i.score, 0), max = items.reduce((a, i) => a + i.max, 0);
  const total = items.reduce((a, i) => a + i.usage.cost_usd, 0);
  const sumNullable = (pick: (u: TurnUsage) => number | null) => {
    const vals = items.map((i) => pick(i.usage)).filter(has);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  const ttfts = items.map((i) => i.ttft_ms).filter(has);
  return {
    config, items: items.length,
    quality: { score, max, pct: max ? Number(((100 * score) / max).toFixed(1)) : null },
    cost: { total_usd: Number(total.toFixed(4)), per_item_usd: items.length ? Number((total / items.length).toFixed(5)) : null },
    tokens: { prompt: items.reduce((a, i) => a + i.usage.prompt_tokens, 0), completion: items.reduce((a, i) => a + i.usage.completion_tokens, 0), cached: sumNullable((u) => u.cached_tokens), reasoning: sumNullable((u) => u.reasoning_tokens) },
    ttft_ms: { p50: quantile(ttfts, 0.5), p95: quantile(ttfts, 0.95), missing: items.length - ttfts.length },
    errors: items.filter((i) => i.error).length,
    fallbacks: items.filter((i) => i.usage.fallback).length,
    untraced: items.filter((i) => i.usage.missing).length,
  };
}

export const TTFT_BUDGET_MS = 1500;

export interface Verdict {
  config: string;
  pass: boolean;
  regressions: Array<{ id: string; baseline: string; candidate: string }>;
  reasons: string[];
}

/** Apply the pass rule to a candidate run against the baseline run of the same items. */
export function applyPassRule(baseline: readonly EvalItem[], candidate: readonly EvalItem[], config: string): Verdict {
  const byId = new Map(candidate.map((i) => [`${i.suite}:${i.id}`, i]));
  const regressions: Verdict['regressions'] = [];
  for (const b of baseline) {
    const c = byId.get(`${b.suite}:${b.id}`);
    const tag = `${b.suite}:${b.id}`;
    if (!c) { regressions.push({ id: tag, baseline: b.label, candidate: 'missing' }); continue; }
    if (c.error) { regressions.push({ id: tag, baseline: b.label, candidate: `error: ${c.error}` }); continue; }
    if (c.usage.fallback) { regressions.push({ id: tag, baseline: b.label, candidate: `answered by fallback ${c.usage.answer_model ?? '?'}` }); continue; }
    if (c.score < b.score || (b.judge === 'pass' && c.judge !== 'pass')) regressions.push({ id: tag, baseline: `${b.label}${b.judge ? ` judge:${b.judge}` : ''}`, candidate: `${c.label}${c.judge ? ` judge:${c.judge}` : ''}` });
  }
  const reasons: string[] = [];
  if (regressions.length) reasons.push(`${regressions.length} scenario regression(s) vs baseline`);
  const bs = summarize('baseline', baseline), cs = summarize(config, candidate);
  if (cs.untraced) reasons.push(`${cs.untraced} item(s) without trace_usage: cost unknown (is ASK_MINDY_TRACE_EVENTS on?)`);
  if (bs.ttft_ms.p50 === null || cs.ttft_ms.p50 === null) reasons.push('time to first token unknown for one side: latency budget not established');
  else if (cs.ttft_ms.p50 > bs.ttft_ms.p50 + TTFT_BUDGET_MS) reasons.push(`median TTFT ${cs.ttft_ms.p50} ms > baseline ${bs.ttft_ms.p50} ms + ${TTFT_BUDGET_MS} ms`);
  return { config, pass: reasons.length === 0, regressions, reasons };
}

const usd = (v: number | null) => (v === null ? '–' : `$${v.toFixed(4)}`);
const ms = (v: number | null) => (v === null ? '–' : `${v}`);

/** Markdown comparison: one row per config, baseline first, then the verdict and regressions per candidate. */
export function comparisonMarkdown(summaries: readonly RunSummary[], verdicts: readonly Verdict[]): string {
  const head = '| Config | Items | Quality | Cost/item | Prompt tok | Cached tok | Reasoning tok | TTFT p50 / p95 ms | Errors | Fallbacks | Pass |\n|---|---|---|---|---|---|---|---|---|---|---|';
  const rows = summaries.map((s) => {
    const v = verdicts.find((x) => x.config === s.config);
    return `| ${s.config} | ${s.items} | ${s.quality.score}/${s.quality.max}${s.quality.pct !== null ? ` (${s.quality.pct}%)` : ''} | ${usd(s.cost.per_item_usd)} | ${s.tokens.prompt} | ${s.tokens.cached ?? '–'} | ${s.tokens.reasoning ?? '–'} | ${ms(s.ttft_ms.p50)} / ${ms(s.ttft_ms.p95)} | ${s.errors} | ${s.fallbacks} | ${v ? (v.pass ? 'PASS' : 'fail') : 'baseline'} |`;
  });
  const detail = verdicts.flatMap((v) => (v.pass ? [] : [`\n**${v.config}**: ${v.reasons.join('; ')}`, ...v.regressions.map((r) => `- ${r.id}: ${r.baseline} → ${r.candidate}`)]));
  return [head, ...rows].join('\n') + (detail.length ? `\n${detail.join('\n')}` : '');
}
