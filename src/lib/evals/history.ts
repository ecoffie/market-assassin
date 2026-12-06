/**
 * Eval run history (Q14): every run appends one line to evals/history/<suite>.jsonl, committed with the PR that ran it.
 * Q15 (`npm run eval -- --explain`) reads it to find the last passing and first failing run of a case.
 *
 * THIS REPOSITORY IS PUBLIC. An entry is built from an ALLOWLIST: suite, kind, config, time, run shape, the
 * fingerprint (hashes, model names, the public config definition and git SHA), and per case only its id, pass,
 * score/max, axis booleans, runs/passes, cost, TTFT, latency and a COUNT of failures. Never stored: prompt or answer
 * text, failure or error messages (they can quote answers or customer data), hosts, emails, tokens, artifacts.
 * `historyEntry` builds the entry field by field, so a new field on a run can never leak into history by accident.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { summarize } from './harness';
import type { RunFingerprint } from './fingerprint';
import type { SuiteKind, SuiteRun } from './types';

export const HISTORY_VERSION = 1;
export const historyPath = (root: string, suite: string) => join(root, 'evals', 'history', `${suite}.jsonl`);

export interface HistoryCase {
  id: string;
  pass: boolean | null;
  score?: number;
  max?: number;
  axes?: Record<string, boolean>;
  runs: number;
  passes: number;
  blocker: boolean;
  held_out: boolean;
  cost_usd: number | null;
  ttft_ms: number | null;
  latency_ms: number | null;
  /** How many failure reasons the case recorded (the text is never stored). */
  failure_count: number;
  /** True when the case errored or could not be graded (the message is never stored). */
  errored: boolean;
}

export interface HistoryEntry {
  v: number;
  at: string;
  suite: string;
  kind: SuiteKind;
  config: string | null;
  runs_per_case: number;
  /** A run limited with --only: its missing cases are not regressions. */
  partial: boolean;
  stopped: boolean;
  fingerprint: RunFingerprint | null;
  summary: {
    cases: number; passed: number; failed: number; ungraded: number; pass_rate: number | null;
    cost_total_usd: number | null; cost_unmeasured: number; ttft_p50_ms: number | null; ttft_p95_ms: number | null;
    axes: Record<string, { passed: number; total: number }>;
  };
  cases: HistoryCase[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Public-only history line for one run (allowlist; see the file header). */
export function historyEntry(run: SuiteRun, opts: { partial: boolean }): HistoryEntry {
  const s = summarize(run);
  return {
    v: HISTORY_VERSION,
    at: run.at,
    suite: run.suite,
    kind: run.kind,
    config: run.config,
    runs_per_case: run.runs_per_case,
    partial: opts.partial,
    stopped: !!run.stopped,
    fingerprint: run.fingerprint ?? null,
    summary: {
      cases: s.cases, passed: s.passed, failed: s.failed, ungraded: s.ungraded, pass_rate: s.pass_rate,
      cost_total_usd: s.cost.total_usd, cost_unmeasured: s.cost.unmeasured, ttft_p50_ms: s.ttft_ms.p50, ttft_p95_ms: s.ttft_ms.p95,
      axes: s.axes,
    },
    cases: run.results.map((r) => ({
      id: r.id,
      pass: r.pass,
      ...(num(r.score) !== null ? { score: r.score } : {}),
      ...(num(r.max) !== null ? { max: r.max } : {}),
      ...(r.axes ? { axes: Object.fromEntries(Object.entries(r.axes).map(([k, v]) => [k, v === true])) } : {}),
      runs: r.runs,
      passes: r.passes,
      blocker: r.blocker,
      held_out: r.held_out,
      cost_usd: num(r.cost_usd),
      ttft_ms: num(r.ttft_ms),
      latency_ms: num(r.latency_ms),
      failure_count: r.failures.length,
      errored: !!r.error,
    })),
  };
}

export function appendHistory(path: string, entry: HistoryEntry): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + '\n');
}

/** Every entry, oldest first. A corrupt line is reported, never silently dropped. */
export function readHistory(path: string): { entries: HistoryEntry[]; bad: number[] } {
  if (!existsSync(path)) return { entries: [], bad: [] };
  const entries: HistoryEntry[] = [];
  const bad: number[] = [];
  readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try { entries.push(JSON.parse(line) as HistoryEntry); } catch { bad.push(i + 1); }
  });
  return { entries, bad };
}
