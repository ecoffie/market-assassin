/**
 * Shared eval harness (#2970, "evals first"): types. One harness, pluggable suites.
 *
 * Kinds decide where a suite can run:
 *   deterministic — pure code over committed gold cases; runs in CI and blocks merges.
 *   db            — read-only against the live database (.env.local); local sessions only.
 *   model         — calls a model (a preview chat route or a provider); costs money; nightly / on demand, k-of-n.
 *   http          — read-only HTTP checks against a deployment (--base); no model, no writes; on demand and post-deploy.
 */
export type SuiteKind = 'deterministic' | 'db' | 'model' | 'http';

/**
 * The subset a suite allows in post-deploy mode (`--post-deploy --base <production>`, gap G1). Only cases that write
 * nothing and spend nothing belong here: production is never a test bed. `writes: false` is a declaration the
 * harness requires, so a suite cannot opt in by accident.
 */
export interface PostDeploySubset {
  cases: string[];
  writes: false;
  note?: string;
}

export interface EvalCase {
  id: string;
  /** A blocker regression fails `--compare` (exit 1). */
  blocker?: boolean;
  /** Held-out: not used when tuning prompts; scored separately. */
  held_out?: boolean;
  /** `hard` cases may never be retired. */
  tags?: string[];
  /** Retired cases are kept in the gold set (never deleted) but not run. */
  retired?: string;
}

export interface CaseOutcome {
  id: string;
  /** null = could not be graded (unknown is never a pass). */
  pass: boolean | null;
  /** Optional graded score (e.g. pass 2 / partial 1 / fail 0). */
  score?: number;
  max?: number;
  /** Per-axis binary results (correctness, grounding, trajectory, ...). */
  axes?: Record<string, boolean>;
  failures: string[];
  /** Cost to run this case, from tokens actually used (usage-cost.ts). null = not measured / unknown. */
  cost_usd?: number | null;
  ttft_ms?: number | null;
  latency_ms?: number | null;
  error?: string | null;
  /**
   * The run's full trace (loop 2 step 1): what was asked, every tool call with its arguments and result, the answer.
   * runSuite hands it to the trace sink (scripts/eval/run.mts writes `<outDir>/traces/`) and drops it from the run
   * JSON, so a case can be re-judged later without a new answer call. Never committed.
   */
  trace?: CaseTrace;
}

/** One run of one case, as asked and answered. */
export interface CaseTrace {
  /** The conversation sent: earlier turns (a follow-up's parent) then the asked message last. */
  turns: Array<{ role: 'user' | 'assistant'; content: string }>;
  tool_calls: Array<{ tool: string; status: string; error_category?: string | null; args?: Record<string, unknown> | null; result_excerpt?: string; truncated?: boolean }>;
  answer: string;
  /** Suite-specific extras (engine, actions, usage notices, ...). */
  meta?: Record<string, unknown>;
}

/** A traced run as written to disk: the trace plus its grade, so failures can be read and re-judged. */
export interface CaseTraceFile extends CaseTrace {
  schema: 1;
  suite: string;
  case_id: string;
  config: string | null;
  run: number;
  sha: string | null;
  outcome: Pick<CaseOutcome, 'pass' | 'failures' | 'axes' | 'score' | 'max' | 'error'>;
}

export interface SuiteContext {
  /** Named config (a staging model config for Ask Mindy), or null for the suite's default. */
  config: string | null;
  /** Spend so far in this process, and a hard budget. Suites check `overBudget()` before each paid call. */
  spentUsd(): number;
  /** `null` = the call's cost could not be measured (no trace_usage): the budget can no longer be enforced. */
  addSpend(usd: number | null): void;
  overBudget(): boolean;
  /** Why overBudget() is true, for the run's `stopped` line. */
  budgetStopReason?(): string | null;
  /** Free-form flags from the CLI (host, email, token, ...). */
  args: Readonly<Record<string, string | undefined>>;
  /** Directory for per-case artifacts (answers, evidence). Never committed. */
  outDir: string;
}

export interface Suite<C extends EvalCase = EvalCase> {
  name: string;
  kind: SuiteKind;
  description: string;
  /** The frozen gold set (manifest is written from this before any case runs). */
  cases(): C[];
  runCase(c: C, ctx: SuiteContext): Promise<CaseOutcome>;
  /** Runs per case for k-of-n (model suites default to 3: a case passes only if every run passes). */
  defaultRuns?: number;
  /** Latency budget mode for `--configs` comparison. Defaults to `'ttft'` (streaming suites); non-streaming batch suites declare `'none'`. */
  configLatencyBudget?: 'ttft' | 'none';
  /** Cases allowed in post-deploy mode against production. Absent = the suite never runs post-deploy. */
  postDeploy?: PostDeploySubset;
  /**
   * What this run depends on besides the git SHA and the case list (Q13 run fingerprint): prompt texts (hashed by the
   * harness), the tool list, the requested model ids and the resolved staging config. A part the suite cannot
   * establish is null (never invented). Absent = the harness records only SHA, case inputs and case ids.
   */
  fingerprintInputs?(ctx: SuiteContext): FingerprintInputs;
}

export interface FingerprintInputs {
  prompts?: Record<string, string>;
  tools?: unknown[] | null;
  models?: string[] | null;
  staging?: { name: string; value: unknown } | null;
  /** Suite-specific run settings that can change a verdict (target host, judge on/off + model, …). */
  settings?: Record<string, unknown>;
}

/** One case's aggregate over its runs. */
export interface CaseResult extends CaseOutcome {
  /** Sum of every MEASURED run's cost (cost_usd is the mean). null = no run measured. */
  cost_total_usd?: number | null;
  /** Runs whose cost could not be measured (never counted as $0). */
  cost_unmeasured_runs?: number;
  blocker: boolean;
  held_out: boolean;
  runs: number;
  passes: number;
  /** Where this case's run traces were written (sink-relative paths). Absent when the suite records none. */
  traces?: string[];
}

export interface SuiteRun {
  suite: string;
  kind: SuiteKind;
  config: string | null;
  sha: string | null;
  at: string;
  runs_per_case: number;
  results: CaseResult[];
  stopped: string | null;
  /** Q13: what this run depended on (src/lib/evals/fingerprint.ts). null = not recorded. */
  fingerprint: import('./fingerprint').RunFingerprint | null;
}

/** Committed at evals/baselines/<suite>.json: main's result per case, with date and SHA. */
export interface Baseline {
  suite: string;
  config: string | null;
  sha: string | null;
  recorded_at: string;
  runs_per_case: number;
  cases: Record<string, { pass: boolean | null; score?: number; blocker: boolean; held_out: boolean }>;
}
