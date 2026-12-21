/**
 * Shared eval harness core (#2970): run a suite (k-of-n), summarize it, record a baseline, compare against one.
 * Pure apart from calling the suite; file I/O lives in scripts/eval/run.mts.
 *
 * Compare rule: a case that passed in the baseline and now fails, errors, is ungraded or is missing is a regression.
 * A regression on a BLOCKER case makes `--compare` exit non-zero; other regressions are reported (and fail under
 * `--strict`, which model-config comparisons use: #2970's "no regression on any scenario").
 */
import type { Baseline, CaseOutcome, CaseResult, EvalCase, Suite, SuiteContext, SuiteRun } from './types';
import { buildRunFingerprint, canonicalJson, markPartial, type RunFingerprint } from './fingerprint';

/**
 * Q13: the run fingerprint for one suite × config, built BEFORE any case runs from the frozen case list. Every case's
 * input is hashed (`case:<id>`, its canonical JSON); the suite adds system prompts, tools, models and staging config.
 */

/**
 * Runs per case. A non-finite or non-integer value throws instead of running zero cases: `Math.max(1, NaN)` is NaN,
 * and a `for (r < NaN)` loop runs nothing and the suite "passes" (2026-12-12, Data Core harness plan rule 7).
 */
export function runsPerCase(suite: Pick<Suite, 'kind' | 'defaultRuns'>, requested: number | undefined): number {
  const n = requested ?? suite.defaultRuns ?? (suite.kind === 'model' ? 3 : 1);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`runs per case must be a whole number (got ${String(n)})`);
  return Math.max(1, n);
}

export function suiteRunFingerprint<C extends EvalCase>(
  suite: Suite<C>, ctx: SuiteContext, opts: { git: { sha: string | null; dirty: boolean | null }; only?: ReadonlySet<string> | null; runs?: number; budgetUsd?: number; deployedSha?: string | null },
): RunFingerprint {
  const cases = suite.cases().filter((c) => !c.retired && (!opts.only || opts.only.has(c.id)));
  const extra = suite.fingerprintInputs?.(ctx) ?? {};
  const prompts: Record<string, string> = { ...(extra.prompts ?? {}) };
  for (const c of cases) prompts[`case:${c.id}`] = canonicalCase(c);
  return buildRunFingerprint({
    git: opts.git, suite: suite.name, config: ctx.config,
    staging: extra.staging ?? null, models: extra.models === undefined ? null : extra.models,
    prompts, tools: extra.tools === undefined ? null : extra.tools, cases: cases.map((c) => c.id),
    // Runs per case changes a k-of-n verdict; the suite adds its own (host, judge, …).
    settings: {
      runs_per_case: runsPerCase(suite, opts.runs),
      // A budget can stop a run early; a stopped run must not share an id with a completed one.
      ...(suite.kind === 'model' && opts.budgetUsd !== undefined ? { budget_usd: opts.budgetUsd } : {}),
      ...(extra.settings ?? {}),
      // The commit the target deployment serves (deployed-sha.ts), when the run targets a host: null = unknown.
      ...(opts.deployedSha !== undefined ? { deployed_sha: opts.deployedSha } : {}),
    },
  });
}

/** Canonical JSON of the case (every field, keys sorted at every depth; a repeated object is kept, never dropped). */
function canonicalCase(c: EvalCase): string {
  return canonicalJson(c);
}

export async function runSuite<C extends EvalCase>(
  suite: Suite<C>,
  ctx: SuiteContext,
  opts: { runs?: number; only?: ReadonlySet<string> | null; sha?: string | null; now?: () => Date; fingerprint?: RunFingerprint | null } = {},
): Promise<SuiteRun> {
  const runs = runsPerCase(suite, opts.runs);
  const results: CaseResult[] = [];
  let stopped: string | null = null;
  for (const c of suite.cases()) {
    if (c.retired) continue;
    if (opts.only && !opts.only.has(c.id)) continue;
    const outs: CaseOutcome[] = [];
    for (let i = 0; i < runs; i++) {
      if (ctx.overBudget()) { stopped = `${ctx.budgetStopReason?.() ?? `budget reached ($${ctx.spentUsd().toFixed(4)})`} before ${c.id} run ${i + 1}`; break; }
      try {
        outs.push(await suite.runCase(c, ctx));
      } catch (e) {
        outs.push({ id: c.id, pass: null, failures: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (outs.length) results.push(aggregate(c, outs, runs));
    if (stopped) break;
  }
  // A stopped run graded only part of the frozen case list: its fingerprint says which (#3034 item 1).
  const fingerprint = opts.fingerprint && stopped ? markPartial(opts.fingerprint, results.map((r) => ({ id: r.id, runs: r.runs }))) : opts.fingerprint ?? null;
  return { suite: suite.name, kind: suite.kind, config: ctx.config, sha: opts.sha ?? null, at: (opts.now?.() ?? new Date()).toISOString(), runs_per_case: runs, results, stopped, fingerprint };
}

/**
 * Spend tracking for one process. Only model suites spend. A paid call whose cost could not be measured
 * (`addSpend(null)`, e.g. a preview with trace usage off) makes the budget unenforceable, so it stops the run before
 * the next paid call instead of counting as $0.
 */
export function spendTracker(kind: Suite['kind'], budgetUsd: number): Pick<SuiteContext, 'spentUsd' | 'addSpend' | 'overBudget' | 'budgetStopReason'> & { unmeasuredCalls(): number } {
  let spent = 0;
  let unmeasured = 0;
  return {
    spentUsd: () => spent,
    unmeasuredCalls: () => unmeasured,
    addSpend: (u) => { if (u === null || !Number.isFinite(u)) unmeasured++; else spent += u; },
    overBudget: () => kind === 'model' && (unmeasured > 0 || spent >= budgetUsd),
    budgetStopReason: () => (kind !== 'model' ? null
      : unmeasured > 0 ? `cost unmeasured on ${unmeasured} call(s): budget cannot be enforced ($${spent.toFixed(4)} measured)`
      : spent >= budgetUsd ? `budget reached ($${spent.toFixed(4)} of $${budgetUsd})` : null),
  };
}

/** k-of-n with k = n: a case passes only when every run passed; any error or ungraded run makes it not a pass. */
export function aggregate(c: EvalCase, outs: CaseOutcome[], plannedRuns: number): CaseResult {
  const passes = outs.filter((o) => o.pass === true).length;
  const anyFail = outs.some((o) => o.pass === false);
  const complete = outs.length === plannedRuns;
  const pass: boolean | null = anyFail ? false : complete && passes === plannedRuns ? true : null;
  const nums = (pick: (o: CaseOutcome) => number | null | undefined) => outs.map(pick).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const scores = nums((o) => o.score);
  const costs = nums((o) => o.cost_usd);
  const worst = outs.find((o) => o.pass === false) ?? outs.find((o) => o.error) ?? outs[0];
  return {
    id: c.id, blocker: !!c.blocker, held_out: !!c.held_out, runs: outs.length, passes, pass,
    // The worst run's score: k-of-n is conservative.
    ...(scores.length ? { score: Math.min(...scores) } : {}),
    ...(typeof worst.max === 'number' ? { max: worst.max } : {}),
    // An axis passes only if it passed in EVERY run that reported it (not just the worst run's axes).
    ...(outs.some((o) => o.axes) ? { axes: outs.reduce<Record<string, boolean>>((acc, o) => { for (const [k, v] of Object.entries(o.axes ?? {})) acc[k] = (acc[k] ?? true) && v === true; return acc; }, {}) } : {}),
    failures: [...new Set(outs.flatMap((o) => o.failures))],
    ...(outs.some((o) => o.not_applicable?.length) ? { not_applicable: [...new Set(outs.flatMap((o) => o.not_applicable ?? []))], na_runs: outs.filter((o) => o.not_applicable?.length).length } : {}),
    ...(outs.some((o) => o.truncated) ? { truncated_runs: outs.filter((o) => o.truncated).length } : {}),
    cost_usd: costs.length ? Number((mean(costs) as number).toFixed(6)) : null,
    cost_total_usd: costs.length ? Number(costs.reduce((a, b) => a + b, 0).toFixed(6)) : null,
    cost_unmeasured_runs: outs.length - costs.length,
    ttft_ms: mean(nums((o) => o.ttft_ms)),
    latency_ms: mean(nums((o) => o.latency_ms)),
    error: outs.find((o) => o.error)?.error ?? null,
  };
}

const quantile = (xs: number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

export interface RunSummary {
  suite: string;
  config: string | null;
  cases: number;
  passed: number;
  failed: number;
  ungraded: number;
  pass_rate: number | null;
  held_out: { cases: number; passed: number };
  blockers: { cases: number; passed: number };
  /**
   * per_success_usd: total cost / cases that passed every run (retries and escalation included), i.e. what one
   * successfully completed task costs (evaluation principle 11). null when no case passed or any run's cost is
   * unmeasured (a partial total would understate it); never $0 and never infinity.
   */
  cost: { total_usd: number | null; per_case_usd: number | null; unmeasured: number; per_success_usd: number | null };
  ttft_ms: { p50: number | null; p95: number | null };
  axes: Record<string, { passed: number; total: number }>;
  /**
   * Checks that could not be decided (e.g. figures behind cut evidence): cases and runs that had one. An n/a check is
   * not a pass, but it does not fail the case either, so a case whose decided checks all passed still counts in
   * `passed`, pass^k and `score`. `passed_with_na` is how many of those passed cases carry an undecided check.
   */
  not_applicable: { cases: number; runs: number; passed_with_na: number };
  /** Runs whose answer hit its token limit (finish_reason 'length'), summed over cases. */
  truncated_runs: number;
  /**
   * Consistency across repeated runs (evaluation principle 7), side by side:
   *   pass_all_k  pass^k: every run of the case passed (the case's `pass`; this stays the release verdict);
   *   pass_any_k  pass@k: at least one run passed;
   *   per_run     passing runs / runs completed (an ungraded run, error or timeout is not a success).
   */
  consistency: {
    runs_per_case: number;
    pass_all_k: { passed: number; cases: number };
    pass_any_k: { passed: number; cases: number };
    per_run: { passed: number; runs: number; rate: number | null };
  };
}

export function summarize(run: SuiteRun): RunSummary {
  const r = run.results;
  const costs = r.map((x) => x.cost_usd).filter((v): v is number => typeof v === 'number');
  // Total = every measured RUN (cost_total_usd), not the sum of per-case means; per_case stays the mean of means.
  // Same rule as history: without a stored total, cost_usd is the per-run mean, so the total is mean × runs.
  const runTotals = r.map((x) => (x.cost_total_usd !== undefined ? x.cost_total_usd : typeof x.cost_usd === 'number' ? x.cost_usd * Math.max(1, x.runs || 1) : null)).filter((v): v is number => typeof v === 'number');
  const total = runTotals.length ? runTotals.reduce((a, b) => a + b, 0) : null;
  const meanTotal = costs.length ? costs.reduce((a, b) => a + b, 0) : null;
  const axes: RunSummary['axes'] = {};
  for (const x of r) for (const [k, v] of Object.entries(x.axes ?? {})) { axes[k] ??= { passed: 0, total: 0 }; axes[k].total++; if (v) axes[k].passed++; }
  const passed = r.filter((x) => x.pass === true).length;
  const unmeasured = r.reduce((n, x) => n + (x.cost_unmeasured_runs !== undefined ? x.cost_unmeasured_runs : typeof x.cost_usd === 'number' ? 0 : 1), 0);
  const runPasses = r.reduce((n, x) => n + (x.passes ?? 0), 0);
  const runsDone = r.reduce((n, x) => n + (x.runs ?? 0), 0);
  return {
    suite: run.suite, config: run.config, cases: r.length, passed,
    failed: r.filter((x) => x.pass === false).length, ungraded: r.filter((x) => x.pass === null).length,
    pass_rate: r.length ? Number(((100 * passed) / r.length).toFixed(1)) : null,
    held_out: { cases: r.filter((x) => x.held_out).length, passed: r.filter((x) => x.held_out && x.pass === true).length },
    blockers: { cases: r.filter((x) => x.blocker).length, passed: r.filter((x) => x.blocker && x.pass === true).length },
    cost: {
      total_usd: total === null ? null : Number(total.toFixed(4)),
      per_case_usd: meanTotal === null || !costs.length ? null : Number((meanTotal / costs.length).toFixed(5)),
      unmeasured,
      per_success_usd: total === null || passed === 0 || unmeasured > 0 ? null : Number((total / passed).toFixed(5)),
    },
    ttft_ms: { p50: quantile(r.map((x) => x.ttft_ms).filter((v): v is number => typeof v === 'number'), 0.5), p95: quantile(r.map((x) => x.ttft_ms).filter((v): v is number => typeof v === 'number'), 0.95) },
    axes,
    not_applicable: { cases: r.filter((x) => x.not_applicable?.length).length, runs: r.reduce((n, x) => n + (x.na_runs ?? 0), 0), passed_with_na: r.filter((x) => x.pass === true && x.not_applicable?.length).length },
    truncated_runs: r.reduce((n, x) => n + (x.truncated_runs ?? 0), 0),
    consistency: {
      runs_per_case: run.runs_per_case,
      pass_all_k: { passed, cases: r.length },
      pass_any_k: { passed: r.filter((x) => (x.passes ?? 0) > 0).length, cases: r.length },
      per_run: { passed: runPasses, runs: runsDone, rate: runsDone ? Number(((100 * runPasses) / runsDone).toFixed(1)) : null },
    },
  };
}

export function toBaseline(run: SuiteRun): Baseline {
  const cases: Baseline['cases'] = {};
  for (const x of run.results) cases[x.id] = { pass: x.pass, ...(typeof x.score === 'number' ? { score: x.score } : {}), blocker: x.blocker, held_out: x.held_out };
  return { suite: run.suite, config: run.config, sha: run.sha, recorded_at: run.at, runs_per_case: run.runs_per_case, cases };
}

export interface Regression { id: string; blocker: boolean; before: string; after: string }
export interface Comparison {
  regressions: Regression[];
  improvements: string[];
  /** Cases in the run that the baseline does not have (new gold cases): reported, never a regression. */
  added: string[];
  blockerRegressions: number;
  table: string;
}

const label = (pass: boolean | null | undefined, score?: number) => (pass === undefined ? 'missing' : pass === null ? 'ungraded' : pass ? 'pass' : 'fail') + (typeof score === 'number' ? ` (${score})` : '');

/**
 * Compare a run with a baseline. `only` limits the comparison to the cases that were asked for (a partial run is not
 * a mass regression of the cases it skipped).
 */
export function compareToBaseline(base: Baseline, run: SuiteRun, opts: { only?: ReadonlySet<string> | null } = {}): Comparison {
  const byId = new Map(run.results.map((x) => [x.id, x]));
  const regressions: Regression[] = [];
  const improvements: string[] = [];
  const rows: string[] = [];
  for (const [id, b] of Object.entries(base.cases)) {
    if (opts.only && !opts.only.has(id)) continue;
    const a = byId.get(id);
    const blocker = a?.blocker ?? b.blocker;
    const before = label(b.pass, b.score), after = label(a?.pass, a?.score);
    let change = 'same';
    const worse = b.pass === true
      ? a?.pass !== true || (typeof b.score === 'number' && typeof a?.score === 'number' && a.score < b.score)
      : typeof b.score === 'number' && typeof a?.score === 'number' && a.score < b.score;
    if (worse) { change = 'REGRESSED'; regressions.push({ id, blocker, before, after }); }
    else if (a?.pass === true && b.pass !== true) { change = 'improved'; improvements.push(id); }
    else if (typeof b.score === 'number' && typeof a?.score === 'number' && a.score > b.score) { change = 'improved'; improvements.push(id); }
    rows.push(`| ${id}${blocker ? ' (blocker)' : ''} | ${before} | ${after} | ${change} |`);
  }
  const added = run.results.filter((x) => !(x.id in base.cases)).map((x) => x.id);
  for (const id of added) rows.push(`| ${id} | new | ${label(byId.get(id)?.pass)} | added |`);
  const table = ['| Case | Baseline | Now | Change |', '|---|---|---|---|', ...rows].join('\n');
  return { regressions, improvements, added, blockerRegressions: regressions.filter((r) => r.blocker).length, table };
}

/** Exit code for `--compare`: 1 on a blocker regression; under strict, on any regression. */
export function compareExitCode(c: Comparison, strict: boolean): 0 | 1 {
  return c.blockerRegressions > 0 || (strict && c.regressions.length > 0) ? 1 : 0;
}

const fmt = (v: number | null, unit = '') => (v === null ? '–' : `${v}${unit}`);

/** pass^k · pass@k · per-run rate · cost per successful task, on one line (principles 7 and 11). */
function consistencyLine(s: RunSummary): string {
  const c = s.consistency;
  const k = c.runs_per_case;
  const rate = c.per_run.rate !== null ? ` (${c.per_run.rate}%)` : '';
  const perSuccess = s.cost.per_success_usd === null ? '–' : `$${s.cost.per_success_usd}`;
  return `consistency pass^${k} ${c.pass_all_k.passed}/${c.pass_all_k.cases} · pass@${k} ${c.pass_any_k.passed}/${c.pass_any_k.cases} · per-run ${c.per_run.passed}/${c.per_run.runs}${rate} · cost/successful task ${perSuccess}`;
}

/**
 * The summary-<config>.json body: the summary and fingerprint exactly as before, then a suite's extra report keys
 * (Suite.runReport) appended after them, never overriding one. No extra = byte-identical to the summary alone.
 */
export function summaryFileJson(s: RunSummary, fp: RunFingerprint | null | undefined, extra?: Record<string, unknown> | null): Record<string, unknown> {
  const base: Record<string, unknown> = { ...s, fingerprint: fp };
  for (const [k, v] of Object.entries(extra ?? {})) if (!(k in base)) base[k] = v;
  return base;
}

export function summaryMarkdown(s: RunSummary, fp?: RunFingerprint | null): string {
  const axes = Object.entries(s.axes).map(([k, v]) => `${k} ${v.passed}/${v.total}`).join(' · ');
  return [
    `**${s.suite}**${s.config ? ` · config \`${s.config}\`` : ''}: ${s.passed}/${s.cases} pass${s.pass_rate !== null ? ` (${s.pass_rate}%)` : ''}, ${s.failed} fail, ${s.ungraded} ungraded`,
    `blockers ${s.blockers.passed}/${s.blockers.cases} · held-out ${s.held_out.passed}/${s.held_out.cases}`,
    `cost/case ${s.cost.per_case_usd === null ? '–' : `$${s.cost.per_case_usd}`}${s.cost.unmeasured ? ` (${s.cost.unmeasured} unmeasured)` : ''} · TTFT p50/p95 ${fmt(s.ttft_ms.p50, ' ms')} / ${fmt(s.ttft_ms.p95, ' ms')}`,
    consistencyLine(s),
    ...(s.not_applicable?.cases ? [`n/a (undecided checks, e.g. figures behind cut evidence): ${s.not_applicable.cases} case(s), ${s.not_applicable.runs} run(s); NOT excluded from the pass count above: ${s.not_applicable.passed_with_na} of the ${s.passed} passed case(s) carry an undecided check (see each trace's verdict.not_applicable)`] : []),
    ...(s.truncated_runs ? [`truncated (answer hit its token limit): ${s.truncated_runs} run(s)`] : []),
    `cost total ${s.cost.total_usd === null ? '–' : `$${s.cost.total_usd}`}`,
    ...(axes ? [`axes: ${axes}`] : []),
    ...(fp ? [`fingerprint ${fp.id.slice(0, 12)} · sha ${fp.git_sha?.slice(0, 8) ?? 'unknown'}${fp.git_dirty === true ? ' (dirty)' : fp.git_dirty === null ? ' (dirty state unknown)' : ''} · models ${fp.models === null ? 'not recorded' : fp.models.join(', ') || 'none'} · tools ${fp.tools?.slice(0, 8) ?? '–'} · staging ${fp.staging_config.name ?? '–'}`] : []),
  ].join('\n');
}

/** Median time to first token may grow by at most this much over the first config. */
export const CONFIG_TTFT_BUDGET_MS = 1500;

export interface ConfigVerdict { config: string | null; pass: boolean; regressions: number; ttftOver: boolean; stopped: boolean; ungraded?: boolean; table: string }

/**
 * Model-config comparison: every later config vs the first, strict (any regression fails), plus the latency budget
 * (an unknown median TTFT on either side fails when `checkTtft` is true). Requires at least one graded case on both
 * sides (unknown / 0-case runs never pass a comparison). Exit 1 when any later config fails.
 */
export function compareConfigs(results: SuiteRun[], opts: { only?: ReadonlySet<string> | null; checkTtft?: boolean } = {}): { verdicts: ConfigVerdict[]; exit: 0 | 1 } {
  if (results.length < 2) return { verdicts: [], exit: 0 };
  const checkTtft = opts.checkTtft ?? true;
  const gradedCount = (run: SuiteRun) => run.results.filter((x) => (!opts.only || opts.only.has(x.id)) && x.pass !== null).length;
  const [first, ...rest] = results;
  const firstTtft = summarize(first).ttft_ms.p50;
  const firstGraded = gradedCount(first);
  const base = toBaseline(first);
  const verdicts = rest.map((r) => {
    const c = compareToBaseline(base, r, opts);
    const ttft = summarize(r).ttft_ms.p50;
    const ttftOver = checkTtft && (firstTtft === null || ttft === null || ttft > firstTtft + CONFIG_TTFT_BUDGET_MS);
    const stopped = !!r.stopped;
    const ungraded = firstGraded === 0 || gradedCount(r) === 0;
    return { config: r.config, pass: c.regressions.length === 0 && !ttftOver && !stopped && !ungraded, regressions: c.regressions.length, ttftOver, stopped, ungraded, table: c.table };
  });
  return { verdicts, exit: verdicts.every((v) => v.pass) ? 0 : 1 };
}
