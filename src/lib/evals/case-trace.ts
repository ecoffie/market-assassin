/**
 * Loop 2, step 2: one tool-call trace per eval case and run (docs/agents/harness-improvement-loop.md).
 *
 * The usage log records what a turn cost; it does not tie the turn to the eval case that sent it. This writes, for
 * every Ask Mindy case run, the ordered tool calls (name, arguments, status, error category, the result excerpt the
 * grader read), the answer, which model answered, cost and timing, and the case's verdict, to
 * `<out>/traces/<config>/<case>.run<N>.json`. `mineFailures` (trace-mine.ts) reads these back to draft new cases, and
 * the patch proposer reads them to suggest one change.
 *
 * Traces stay in the run's --out directory, never in the repo: a result excerpt can hold contact details. Writing a
 * trace never changes a verdict, and a write error is reported on the case, never swallowed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';
import type { CaseOutcome } from './types';

export const TRACE_VERSION = 1;

export interface TraceToolCall {
  i: number;
  tool: string;
  status: string;
  error_category: string | null;
  args: Record<string, unknown> | null;
  result_excerpt: string;
  truncated: boolean;
  /** The tool's own run time (ms), when the route reported it. */
  latency_ms?: number | null;
}

export interface CaseTrace {
  trace_version: number;
  case_id: string;
  config: string;
  run: number;
  at: string;
  ask: string;
  tools: TraceToolCall[];
  answer: string;
  engine: string | null;
  answer_model: string | null;
  fallback: boolean;
  /** The model that planned the turn and whether a planner attempt failed first (a fallback planner on the arm). */
  planner_model?: string | null;
  planner_fallback?: boolean;
  cost_usd: number | null;
  ttft_ms: number | null;
  latency_ms: number | null;
  error: string | null;
  verdict: { pass: boolean | null; failures: string[]; axes?: Record<string, boolean>; not_applicable?: string[] };
  /**
   * The turn's raw `trace_usage` event(s), as the route sent them: per-step provider, model and token usage, answer
   * attempts and notices. Kept so a turn whose cost came back unmeasured shows which step reported no usage
   * (2026-12-12: one terra-low turn stopped a benchmark run and the trace could not say why). Holds model names,
   * token counts and notice codes only, never tool results.
   */
  usage_events?: Array<Record<string, unknown>>;
}

export function buildCaseTrace(input: {
  caseId: string; config: string; run: number; ask: string; turn: ChatTurn; outcome: CaseOutcome;
  answerModel: string | null; fallback: boolean; plannerModel?: string | null; plannerFallback?: boolean; now?: Date;
}): CaseTrace {
  const { turn, outcome } = input;
  return {
    trace_version: TRACE_VERSION,
    case_id: input.caseId, config: input.config, run: input.run, at: (input.now ?? new Date()).toISOString(), ask: input.ask,
    tools: turn.evidence.map((e, i) => ({
      i, tool: e.tool, status: e.status, error_category: e.error_category ?? null, args: e.args ?? null,
      result_excerpt: e.result_excerpt ?? '', truncated: !!e.truncated, latency_ms: e.latency_ms ?? null,
    })),
    answer: turn.answer, engine: turn.engine ?? null, answer_model: input.answerModel, fallback: input.fallback,
    planner_model: input.plannerModel ?? null, planner_fallback: !!input.plannerFallback,
    cost_usd: outcome.cost_usd ?? null, ttft_ms: outcome.ttft_ms ?? null, latency_ms: outcome.latency_ms ?? null,
    error: outcome.error ?? turn.error ?? null,
    verdict: { pass: outcome.pass, failures: outcome.failures, ...(outcome.axes ? { axes: outcome.axes } : {}), ...(outcome.not_applicable?.length ? { not_applicable: outcome.not_applicable } : {}) },
    usage_events: turn.usage ?? [],
  };
}

/** A case id or config as a file name: `traj:find-x` → `traj_find-x`. */
export const traceFileTag = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_');

export function tracePath(outDir: string, config: string, caseId: string, run: number): string {
  return join(outDir, 'traces', traceFileTag(config), `${traceFileTag(caseId)}.run${run}.json`);
}

/** Write one trace. Returns the path, or the error text (the caller adds it to the case's failures). */
export function writeCaseTrace(outDir: string, trace: CaseTrace): { path: string } | { error: string } {
  const p = tracePath(outDir, trace.config, trace.case_id, trace.run);
  try {
    mkdirSync(join(outDir, 'traces', traceFileTag(trace.config)), { recursive: true });
    writeFileSync(p, JSON.stringify(trace, null, 2));
    return { path: p };
  } catch (e) {
    return { error: `trace not written (${p}): ${e instanceof Error ? e.message : String(e)}` };
  }
}
