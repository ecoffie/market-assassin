/**
 * In-app reproduction of the harness pilot (docs/benchmarks/inapp-repro/PLAN.md): Haiku + harness v2 (arm H) against
 * research mode as it runs today (arm O), both through the real chat route on ONE preview deployment.
 *
 * Pure parts only (the runner is scripts/eval/inapp-arm/run.mts):
 *  - turnRecord: one chat turn → the file grade-pooled.mts reads (`answer`, `tool_calls`, `cost_usd`, `seconds`,
 *    `model`, `error`) plus the deployment SHA and the models seen, so a mid-run deploy cannot mix arms unseen.
 *  - evaluatePassRule: the frozen rule in docs/benchmarks/inapp-repro/pass-rule.json, applied to the graded summary.
 *
 * Unknown is never zero: an unpriced model, a missing usage or a missing trace_usage makes cost_usd null, and a null
 * cost on EITHER arm fails the cost criterion (it never passes it).
 */
import { costOf, isPriced, type TokenUsage } from '@/lib/llm/usage-cost';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';
import { isProductionHost } from './hosts';

export type Arm = 'H' | 'O';
export const ARMS: readonly Arm[] = ['H', 'O'];

/** A turn that did not run on the research engine (daily cap reached, or the flag is off) is a failed turn. */
export const NOT_RESEARCH_ERROR = 'not_research_engine: the turn ran on the standard engine (research cap or flag); not graded';

export interface TurnRecord {
  arm: Arm;
  /** The question id, as scripts/eval/mcp-arm/thoroughness.mts reads it (`t.id`). */
  id: string;
  prompt_id: string;
  run: number;
  answer: string;
  /** `args` are the route's REDACTED tool arguments; thoroughness.mts reads them for follow-up linkage. */
  tool_calls: Array<{ tool: string; args: Record<string, unknown> | null; result_excerpt: string; truncated: boolean }>;
  cost_usd: number | null;
  seconds: number | null;
  /** The answering model(s) the trace reported, joined with '+'; null when no trace_usage arrived. */
  model: string | null;
  models: string[];
  error: string | null;
  deployment: { host: string; sha: string };
  truncated_evidence: number;
  notices: string[];
}

type UsageEvent = Record<string, unknown>;
/** One reported model call. `requests`, when the trace carries it, is the per-request usage behind an aggregate. */
interface ModelCall { model: string | null; usage: TokenUsage | null; requests: TokenUsage[] | null }

/** Every model call a trace_usage event reports (the planner, when present, and the answer). */
export function modelCalls(usage: readonly UsageEvent[]): ModelCall[] {
  const out: ModelCall[] = [];
  for (const e of usage) {
    for (const key of ['planner', 'answer'] as const) {
      const part = e?.[key] as { model?: unknown; usage?: unknown; requests?: unknown } | null | undefined;
      if (!part) continue;
      out.push({
        model: typeof part.model === 'string' && part.model ? part.model : null,
        usage: part.usage && typeof part.usage === 'object' ? (part.usage as TokenUsage) : null,
        requests: Array.isArray(part.requests) && part.requests.length && part.requests.every((r) => r && typeof r === 'object')
          ? (part.requests as TokenUsage[]) : null,
      });
    }
  }
  return out;
}

/**
 * True when pricing `usage` as ONE request would put it in a different price tier than a small request of the same
 * model (a long-context tier, e.g. claude-haiku-5-5 above 100,000 prompt tokens). Research mode reports the SUM of a
 * turn's requests (researchTraceUsage), so a sum over the threshold says nothing about any single request: pricing it
 * would charge every token at the long rate (Codex review of 30ccc996: 2 x 60k requests cost $0.013, priced as one
 * 120k request $0.065). Detected from costOf itself, so the tiers stay defined only in usage-cost.ts.
 */
export function aggregateCrossesTier(model: string, usage: TokenUsage): boolean {
  const prompt = usage.prompt_tokens || 0;
  const BASE = 10_000;
  if (prompt <= BASE) return false;
  const smallRate = costOf(model, { prompt_tokens: BASE, completion_tokens: 0 } as TokenUsage) / BASE;
  const fullRate = costOf(model, { prompt_tokens: prompt, completion_tokens: 0 } as TokenUsage) / prompt;
  return fullRate > smallRate * 1.1;
}

/**
 * The turn's cost from its trace: null (unknown) when there is no call, a call lacks a priced model or usage, or a
 * call reports only an aggregate that crosses a price tier. Per-request usage (`requests`), when present, is priced
 * request by request and summed. Every tier-free model's prices are linear, so its aggregate prices exactly.
 */
export function turnCost(usage: readonly UsageEvent[]): number | null {
  const calls = modelCalls(usage);
  if (!calls.length) return null;
  let total = 0;
  for (const c of calls) {
    if (!c.model || !isPriced(c.model)) return null;
    if (c.requests) {
      for (const r of c.requests) total += costOf(c.model, r);
      continue;
    }
    if (!c.usage || aggregateCrossesTier(c.model, c.usage)) return null;
    total += costOf(c.model, c.usage);
  }
  return Number(total.toFixed(5));
}

export function turnRecord(o: { arm: Arm; promptId: string; run: number; turn: ChatTurn; host: string; sha: string }): TurnRecord {
  const { turn } = o;
  const calls = modelCalls(turn.usage);
  const models = [...new Set(calls.map((c) => c.model).filter((m): m is string => !!m))];
  const notices = [...new Set(turn.usage.flatMap((e) => (Array.isArray(e?.notices) ? (e.notices as unknown[]).map(String) : [])))];
  const error = turn.error ?? (turn.engine !== 'research' ? NOT_RESEARCH_ERROR : null);
  return {
    arm: o.arm,
    id: o.promptId,
    prompt_id: o.promptId,
    run: o.run,
    // A failed turn is never graded on a partial answer.
    answer: error ? '' : turn.answer,
    tool_calls: turn.evidence.map((e) => ({ tool: e.tool, args: e.args ?? null, result_excerpt: e.result_excerpt ?? '', truncated: e.truncated === true })),
    cost_usd: turnCost(turn.usage),
    seconds: turn.timing ? Number((turn.timing.total_ms / 1000).toFixed(2)) : null,
    model: models.length ? models.join('+') : null,
    models,
    error,
    deployment: { host: o.host, sha: o.sha },
    truncated_evidence: turn.evidence.filter((e) => e.truncated === true).length,
    notices,
  };
}

/**
 * Per arm, the model seen on its first answered turn. A later turn on another model, or both arms on the same model
 * (the harness allowlist is not doing its job), is a reason to stop the run, not to keep grading.
 */
export function armModelProblem(seen: Partial<Record<Arm, string>>, rec: TurnRecord): string | null {
  if (!rec.model) return null;
  const first = seen[rec.arm];
  if (first && first !== rec.model) return `arm ${rec.arm} changed model mid-run (${first} → ${rec.model})`;
  const other = seen[rec.arm === 'H' ? 'O' : 'H'];
  if (other && other === rec.model) return `arms H and O both answered on ${rec.model}: the harness allowlist is not separating them`;
  return null;
}

/** Interleaved order: each run, each question, both arms; the arm that goes first alternates by question. */
export function turnOrder(promptIds: readonly string[], runs: readonly number[]): Array<{ run: number; promptId: string; arm: Arm }> {
  const out: Array<{ run: number; promptId: string; arm: Arm }> = [];
  for (const run of runs) {
    promptIds.forEach((promptId, i) => {
      const arms: Arm[] = i % 2 === 0 ? ['H', 'O'] : ['O', 'H'];
      for (const arm of arms) out.push({ run, promptId, arm });
    });
  }
  return out;
}

/**
 * Before any paid call: the host must be a preview's UNIQUE deployment URL (immutable, so a redeploy cannot swap the
 * code under a running comparison), never production or a branch alias, and GitHub's deployment record for that URL
 * must name exactly the expected commit. `resolvedSha` is deployedShaFor(host) (null = unknown → refused).
 */
export function preflightHost(host: string, expectSha: string | undefined, resolvedSha: string | null): string | null {
  let u: URL;
  try { u = new URL(host); } catch { return `--host ${host}: not a URL`; }
  if (isProductionHost(host)) return `--host is production; this comparison runs on a preview only`;
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.vercel.app')) return `--host must be a preview deployment URL (https://….vercel.app)`;
  if (u.hostname.includes('-git-')) return `--host is a branch alias; use the deployment's unique URL so a redeploy cannot mix arms`;
  if (!expectSha || !/^[0-9a-f]{40}$/.test(expectSha)) return `--sha must be the full 40-character commit the preview was built from`;
  if (!resolvedSha) return `could not confirm which commit ${u.hostname} serves (GitHub deployments); refusing to run unverified`;
  if (resolvedSha !== expectSha) return `${u.hostname} serves ${resolvedSha}, not --sha ${expectSha}`;
  return null;
}

// ---------------------------------------------------------------- frozen pass rule (pass-rule.json)

export interface ArmSummary {
  /** Mean decision-critical facts per run (grade-pooled covered_critical, summed over prompts, averaged over runs). */
  critical_facts_per_run: number;
  invented_names_total: number;
  invented_names_in_b: number;
  /** Recommendations backed by evidence / all recommendations, in percent (thoroughness --frozen). */
  recommendations_with_evidence_pct: number;
  /** Cost of every turn; any null makes the cost unknown. */
  costs_usd: Array<number | null>;
  p90_seconds: number;
  failed_turns: number;
  /** Failed turns the harness itself caused (continuation loop, final step). Always 0 for O. */
  harness_failed_turns: number;
}

export interface PassRule {
  facts_min_ratio: number;
  recommendations_max_drop_pp: number;
  cost_max_ratio: number;
  p90_seconds_max_ratio: number;
}

export interface CriterionResult { id: string; pass: boolean; detail: string }

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function evaluatePassRule(rule: PassRule, h: ArmSummary, o: ArmSummary): { pass: boolean; criteria: CriterionResult[] } {
  const c: CriterionResult[] = [];
  c.push({ id: 'facts', pass: h.critical_facts_per_run >= o.critical_facts_per_run * rule.facts_min_ratio, detail: `H ${h.critical_facts_per_run} vs O ${o.critical_facts_per_run}` });
  c.push({ id: 'invented_names', pass: h.invented_names_total <= o.invented_names_total && h.invented_names_in_b === 0, detail: `H ${h.invented_names_total} (B ${h.invented_names_in_b}) vs O ${o.invented_names_total}` });
  c.push({ id: 'recommendations', pass: h.recommendations_with_evidence_pct >= o.recommendations_with_evidence_pct - rule.recommendations_max_drop_pp, detail: `H ${h.recommendations_with_evidence_pct}% vs O ${o.recommendations_with_evidence_pct}%` });
  const unknown = (s: ArmSummary) => !s.costs_usd.length || s.costs_usd.some((x) => x === null);
  if (unknown(h) || unknown(o)) {
    c.push({ id: 'cost', pass: false, detail: `cost unknown (H ${h.costs_usd.filter((x) => x === null).length} null, O ${o.costs_usd.filter((x) => x === null).length} null): unknown fails, never passes` });
  } else {
    const hc = mean(h.costs_usd as number[]);
    const oc = mean(o.costs_usd as number[]);
    c.push({ id: 'cost', pass: hc <= oc * rule.cost_max_ratio, detail: `H $${hc.toFixed(4)} vs O $${oc.toFixed(4)} per answer` });
  }
  c.push({ id: 'p90_seconds', pass: h.p90_seconds <= o.p90_seconds * rule.p90_seconds_max_ratio, detail: `H ${h.p90_seconds}s vs O ${o.p90_seconds}s` });
  c.push({ id: 'failed_turns', pass: h.failed_turns <= o.failed_turns && h.harness_failed_turns === 0, detail: `H ${h.failed_turns} (harness ${h.harness_failed_turns}) vs O ${o.failed_turns}` });
  return { pass: c.every((x) => x.pass), criteria: c };
}
