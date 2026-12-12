/**
 * Scheduled Ask Mindy regression (Agent 4 / Eric, 2026-11-29: "productize the repeated hand processes"). The engine
 * Claude Local has been running by hand all week: the 35-prompt competition suite and the Claude + MCP baseline set,
 * graded by competition-grade.ts / benchmark-grade.ts. This module is the PURE half: plan a batch, run it through an
 * injected `ask` (the route does the HTTP with the TEST account's token), store each graded result through an injected
 * store, and when the run is complete diff it against the last completed run.
 *
 * A full run (~43 prompts at 30-120 s each) is longer than one cron invocation, so a run spans several fires: each fire
 * takes the open run (or opens one) and works until its time budget, then stops. Nothing here reads env, the clock or
 * the network directly; the route and its approvals (token, cron row, storage) are separate.
 */
import { gradeCompetition, type CompetitionPrompt } from './competition-grade';
import { gradeRow, evidenceText, type BenchmarkPrompt } from './benchmark-run';
import type { ToolEvidence } from './grade';
import { isProviderQuotaFailure } from './chat-client';

export type RegressionSet = 'competition' | 'baseline';

export interface RegressionPrompt {
  set: RegressionSet;
  id: string;
  prompt: string;
  surface: 'app' | 'map';
  /** Follow-ups run in their parent's conversation with its turn as history. */
  follow_up_of?: string;
  competition?: CompetitionPrompt;
  baseline?: BenchmarkPrompt;
}

export interface RegressionResult {
  run_id: string;
  set: RegressionSet;
  prompt_id: string;
  /** null = could not be graded (the turn errored or returned nothing). */
  pass: boolean | null;
  failed_checks: string[];
  error: string | null;
  /** Kept short: the report needs the opening, not the whole answer. */
  answer_excerpt: string;
  engine: 'research' | 'standard' | null;
  ms: number;
}

export interface RegressionRun { run_id: string; started_at: string; completed_at: string | null }

/** Storage the route provides (a table once approved); an in-memory store backs the tests. */
export interface RegressionStore {
  openRun(): Promise<RegressionRun | null>;
  startRun(runId: string, startedAt: string): Promise<RegressionRun>;
  results(runId: string): Promise<RegressionResult[]>;
  saveResult(r: RegressionResult): Promise<void>;
  completeRun(runId: string, completedAt: string): Promise<void>;
  /** The most recent COMPLETED run before this one, for the diff. */
  lastCompletedRun(beforeRunId: string): Promise<RegressionRun | null>;
  /** The most recently STARTED run of any status (running, completed or failed), for the nightly cadence. */
  latestRun(): Promise<RegressionRun | null>;
  /** Close a run without completing it (it cannot be graded); it is never resumed or diffed. */
  abandonRun(runId: string, at: string): Promise<void>;
}

/** gradeTurn's error for a turn that arrived without tool evidence (the account is not traced). */
export const NO_EVIDENCE_ERROR = 'no tool evidence (trace not enabled for this account, or no tool was called)';
const isNoEvidence = (r: Pick<RegressionResult, 'error'>) => r.error === NO_EVIDENCE_ERROR;

export interface AskResult {
  answer: string;
  evidence: ToolEvidence[];
  actions?: Array<{ name: string; needs_confirm?: boolean }>;
  engine: 'research' | 'standard';
  error: string | null;
  ms: number;
  sessionId: string | null;
}

/** limits.timeLeftMs: wall time this fire may still use; the caller bounds its request to it (2026-11-30). */
export type Ask = (p: RegressionPrompt, history: Array<{ role: 'user' | 'assistant'; content: string }>, sessionId: string | null, limits?: { timeLeftMs: number }) => Promise<AskResult>;

/** Prompts still to run in this run, parents before follow-ups (fixture order already guarantees it). */
export function remaining(prompts: RegressionPrompt[], done: RegressionResult[]): RegressionPrompt[] {
  const finished = new Set(done.map((r) => `${r.set}:${r.prompt_id}`));
  return prompts.filter((p) => !finished.has(`${p.set}:${p.id}`));
}

/**
 * The stored answer: the whole answer, capped (Release Bay, 2026-11-29). 600 characters was too short to tell a wrong
 * answer from a too-strict grader, and a resumed run feeds the stored answer back as a follow-up's parent history.
 * Internal, service-role-only table (RLS forced by 20261130). The column keeps its name, answer_excerpt.
 */
export const ANSWER_CAP = 20_000;

/** Checks that read the turn's records or app actions; text-only checks (gates, freshness, limits, trade) are not enough on their own. */
const EVIDENCE_OR_ACTION_CHECKS: ReadonlySet<string> = new Set(['save_confirm_card', 'coverage', 'not_reported_never_counted', 'set_aside_labelled', 'no_set_aside_mixing', 'geography', 'places_from_counts', 'contacts_cite_notice_date']);

export function gradeTurn(p: RegressionPrompt, a: AskResult, runId: string, opts: { profileTrade?: string | null; requireEvidence?: boolean } = {}): RegressionResult {
  const base = { run_id: runId, set: p.set, prompt_id: p.id, answer_excerpt: a.answer.slice(0, ANSWER_CAP), engine: a.error ? null : a.engine, ms: a.ms };
  if (a.error || !a.answer.trim()) return { ...base, pass: null, failed_checks: [], error: a.error ?? 'empty answer' };
  // Without tool evidence the graders can only read the text: never call that a pass. On production this means the
  // test account is not in ASK_MINDY_TRACE_ACCOUNTS; a mostly-ungraded run alerts (shouldAlert).
  // A save or a plan follow-up answers from the conversation or proposes an app action; it need not call a data tool.
  const toolOptional = p.competition?.kind === 'save' || p.competition?.kind === 'plan';
  if (opts.requireEvidence && !a.evidence.length && !toolOptional) return { ...base, pass: null, failed_checks: [], error: NO_EVIDENCE_ERROR };
  if (p.set === 'competition' && p.competition) {
    const g = gradeCompetition(p.competition, { answer: a.answer, evidence: evidenceText(a.evidence), tools: a.evidence.map((e) => e.tool), actions: a.actions }, opts);
    // A save / plan turn graded without tool evidence must pass on something real (the save card), not because every
    // evidence-based check came back "does not apply" (Reviewer A on #2802). Text-only checks do not count.
    if (toolOptional && !a.evidence.length) {
      const substantive = g.checks.filter((c) => c.pass !== null && EVIDENCE_OR_ACTION_CHECKS.has(c.check));
      if (!substantive.length) return { ...base, pass: null, failed_checks: [], error: 'no tool evidence and nothing substantive to grade' };
    }
    return { ...base, pass: g.pass, failed_checks: g.checks.filter((c) => c.pass === false).map((c) => `${c.check}: ${c.detail}`), error: null };
  }
  if (p.set === 'baseline' && p.baseline) {
    const row = gradeRow(p.baseline, { answer: a.answer, evidence: a.evidence, engine: a.engine, error: null });
    const hard = row.grade ? Object.entries(row.grade.hard).filter(([, d]) => d.verdict === 'worse').map(([k, d]) => `${k}: ${d.ask.slice(0, 2).join('; ')}`) : [];
    return { ...base, pass: row.grade ? !row.grade.blocks_release : null, failed_checks: hard, error: null };
  }
  return { ...base, pass: null, failed_checks: [], error: 'no grader for this prompt' };
}

export interface BatchOutcome {
  run_id: string;
  ran: string[];
  remaining: number;
  completed: boolean;
  diff?: RunDiff;
  /** No new run: the last run started less than minRunIntervalMs ago (the cron window fires every 10 minutes). */
  skipped?: 'recent_run';
  /** The run was abandoned: its first noEvidenceProbe turns all arrived without tool evidence. */
  cannot_grade?: boolean;
  /** The run was abandoned: the model provider refused for billing (credit exhausted). Nothing more runs until credit is added. */
  provider_quota?: boolean;
}

/**
 * One cron fire: continue the open run (or open one), run prompts until `budgetMs` would be exceeded (estimated from
 * the slowest turn so far), store each result, and complete the run when nothing remains.
 */
export async function runBatch(opts: {
  store: RegressionStore;
  prompts: RegressionPrompt[];
  ask: Ask;
  now: () => number;
  newRunId: () => string;
  budgetMs: number;
  /** Assumed duration of a turn before one has been timed in this fire. */
  estimateMs?: number;
  profileTrade?: string | null;
  requireEvidence?: boolean;
  /**
   * Hard wall-time limit for this fire (the function's maxDuration minus headroom). A turn is never started with less
   * than minTurnMs left, and each ask gets the time left so its request ends before the function is killed (a killed
   * fire saves nothing and retries the same prompt forever).
   */
  hardDeadlineMs?: number;
  minTurnMs?: number;
  /**
   * Nightly cadence (2026-12-05): with no open run, start a new one only if the latest run of any status started at
   * least this long ago. The cron window (every 10 minutes, 02:00–04:59 UTC) exists to RESUME a long run; once a run
   * finishes, the remaining fires that night do nothing. An open run always resumes.
   */
  minRunIntervalMs?: number;
  /**
   * Stop early when the run cannot be graded: if the run's first N turns all arrive without tool evidence (the test
   * account is not traced), abandon it rather than spend every prompt on answers no grader can read.
   */
  noEvidenceProbe?: number;
}): Promise<BatchOutcome> {
  const start = opts.now();
  let run = await opts.store.openRun();
  if (!run && opts.minRunIntervalMs !== undefined) {
    const latest = await opts.store.latestRun();
    if (latest && start - Date.parse(latest.started_at) < opts.minRunIntervalMs) {
      return { run_id: latest.run_id, ran: [], remaining: 0, completed: false, skipped: 'recent_run' };
    }
  }
  run ??= await opts.store.startRun(opts.newRunId(), new Date(start).toISOString());
  const done = await opts.store.results(run.run_id);
  const graded: RegressionResult[] = [...done];
  const answers = new Map<string, { answer: string; sessionId: string | null; prompt: string }>();
  // Follow-ups need their parent's answer: parents finished in an earlier fire carry only an excerpt, which is enough
  // context for "narrow that" turns; the parent's session continues the conversation.
  for (const r of done) answers.set(`${r.set}:${r.prompt_id}`, { answer: r.answer_excerpt, sessionId: null, prompt: opts.prompts.find((p) => p.set === r.set && p.id === r.prompt_id)?.prompt ?? '' });
  // Until a turn is timed in this fire, assume estimateMs; after that, the slowest turn seen.
  let slowest = opts.estimateMs ?? 120_000;
  let timed = false;
  const ran: string[] = [];
  for (const p of remaining(opts.prompts, done)) {
    if (opts.now() - start + slowest > opts.budgetMs) break;
    const timeLeftMs = opts.hardDeadlineMs === undefined ? Number.POSITIVE_INFINITY : opts.hardDeadlineMs - (opts.now() - start);
    if (timeLeftMs < (opts.minTurnMs ?? 60_000)) break;
    const parent = p.follow_up_of ? answers.get(`${p.set}:${p.follow_up_of}`) : undefined;
    const history = parent ? [{ role: 'user' as const, content: parent.prompt }, { role: 'assistant' as const, content: parent.answer }] : [];
    const t0 = opts.now();
    const a = await opts.ask(p, history, parent?.sessionId ?? null, { timeLeftMs }).catch((e): AskResult => ({ answer: '', evidence: [], engine: 'standard', error: `request: ${e instanceof Error ? e.message : String(e)}`, ms: opts.now() - t0, sessionId: null }));
    // Credit exhausted: every remaining turn would fail in ~150 ms the same way (782 such turns on 2026-12-04/05).
    // Abandon the run without saving this result, so the next run starts clean once credit is back.
    if (isProviderQuotaFailure(a.error)) {
      await opts.store.abandonRun(run.run_id, new Date(opts.now()).toISOString());
      return { run_id: run.run_id, ran, remaining: remaining(opts.prompts, graded).length, completed: false, provider_quota: true };
    }
    slowest = timed ? Math.max(slowest, opts.now() - t0) : opts.now() - t0;
    timed = true;
    const r = gradeTurn(p, a, run.run_id, { profileTrade: opts.profileTrade, requireEvidence: opts.requireEvidence });
    await opts.store.saveResult(r);
    graded.push(r);
    answers.set(`${p.set}:${p.id}`, { answer: a.answer, sessionId: a.sessionId, prompt: p.prompt });
    ran.push(`${p.set}:${p.id}`);
    const probe = opts.noEvidenceProbe;
    if (probe && graded.length === probe && graded.every(isNoEvidence)) {
      await opts.store.abandonRun(run.run_id, new Date(opts.now()).toISOString());
      return { run_id: run.run_id, ran, remaining: remaining(opts.prompts, graded).length, completed: false, cannot_grade: true };
    }
  }
  const left = remaining(opts.prompts, await opts.store.results(run.run_id)).length;
  if (left > 0) return { run_id: run.run_id, ran, remaining: left, completed: false };
  await opts.store.completeRun(run.run_id, new Date(opts.now()).toISOString());
  const prev = await opts.store.lastCompletedRun(run.run_id);
  const diff = diffRuns(prev ? await opts.store.results(prev.run_id) : null, await opts.store.results(run.run_id));
  return { run_id: run.run_id, ran, remaining: 0, completed: true, diff };
}

// ── Diff and report ─────────────────────────────────────────────────────────────────────────────

export interface RunDiff {
  /** Passed last run, fails (or errors) now: these alert. */
  regressions: RegressionResult[];
  /** Failed last run, passes now. */
  fixed: RegressionResult[];
  still_failing: RegressionResult[];
  /** No previous result (first run, or a new prompt): failing ones are listed, not alerted as regressions. */
  new_failing: RegressionResult[];
  errors: RegressionResult[];
  counts: { total: number; pass: number; fail: number; ungraded: number };
  had_previous: boolean;
  /** Turns that arrived without tool evidence (the account is not traced). */
  no_evidence: number;
  /** Prompts whose result (pass / fail / ungraded) differs from the previous run, or that are new. */
  changed: number;
}

export function diffRuns(prev: RegressionResult[] | null, curr: RegressionResult[]): RunDiff {
  const before = new Map((prev ?? []).map((r) => [`${r.set}:${r.prompt_id}`, r]));
  const d: RunDiff = { regressions: [], fixed: [], still_failing: [], new_failing: [], errors: [], counts: { total: curr.length, pass: 0, fail: 0, ungraded: 0 }, had_previous: !!prev, no_evidence: 0, changed: 0 };
  for (const r of curr) {
    if (r.pass === true) d.counts.pass++; else if (r.pass === false) d.counts.fail++; else d.counts.ungraded++;
    if (r.error) d.errors.push(r);
    if (isNoEvidence(r)) d.no_evidence++;
    const p = before.get(`${r.set}:${r.prompt_id}`);
    if (!p || p.pass !== r.pass) d.changed++;
    if (!p) { if (r.pass !== true) d.new_failing.push(r); continue; }
    if (p.pass === true && r.pass !== true) d.regressions.push(r);
    else if (p.pass !== true && r.pass === true) d.fixed.push(r);
    else if (p.pass !== true && r.pass !== true) d.still_failing.push(r);
  }
  return d;
}

/** Alert on a regression, or when most of the run could not be graded (the run itself is broken). */
export function shouldAlert(d: RunDiff): boolean {
  return alertDecision(d) !== 'none';
}

/**
 * What a completed run should send (2026-12-05):
 * - `cannot_grade`: most turns arrived without tool evidence. One fixed message per UTC day (the route dedupes), never
 *   a list of every prompt.
 * - `regression`: a prompt that passed last run does not pass now.
 * - `ungraded`: over a quarter of the run could not be graded, and the result is new or changed since the last run.
 * - `none`: no regression and nothing changed. A run identical to the last one is not news.
 */
export type AlertDecision = 'cannot_grade' | 'regression' | 'ungraded' | 'none';
export function alertDecision(d: RunDiff): AlertDecision {
  const total = d.counts.total;
  if (total > 0 && (d.no_evidence ?? 0) / total > 0.5) return 'cannot_grade';
  if (d.regressions.length > 0) return 'regression';
  const changed = !d.had_previous || (d.changed ?? 1) > 0;
  if (total > 0 && d.counts.ungraded / total > 0.25 && changed) return 'ungraded';
  return 'none';
}

export function regressionReport(d: RunDiff, meta: { run_id: string; host: string; completed_at: string }): string {
  const line = (r: RegressionResult) => `- ${r.set}/${r.prompt_id}: ${r.error ? `error: ${r.error}` : r.failed_checks.join('; ') || 'failed'}`;
  const out = [
    `Ask Mindy scheduled regression: ${meta.run_id} on ${meta.host}, completed ${meta.completed_at.slice(0, 16).replace('T', ' ')} UTC`,
    `${d.counts.pass} pass, ${d.counts.fail} fail, ${d.counts.ungraded} not graded, of ${d.counts.total}.${d.had_previous ? '' : ' First run: no previous run to compare.'}`,
    '',
    `Regressions (passed last run, not now): ${d.regressions.length}`, ...d.regressions.map(line),
    '', `Fixed since last run: ${d.fixed.length}`, ...d.fixed.map((r) => `- ${r.set}/${r.prompt_id}`),
    '', `Still failing: ${d.still_failing.length}`, ...d.still_failing.map(line),
    ...(d.new_failing.length ? ['', `Failing with no previous result: ${d.new_failing.length}`, ...d.new_failing.map(line)] : []),
  ];
  return out.join('\n');
}

/** The prompts a run covers: the competition suite plus the baseline B-prompts (H/N routing is a unit test). */
export function regressionPrompts(competition: CompetitionPrompt[], baseline: BenchmarkPrompt[]): RegressionPrompt[] {
  return [
    ...competition.map((c) => ({ set: 'competition' as const, id: c.id, prompt: c.prompt, surface: c.surface, ...(c.follow_up_of ? { follow_up_of: c.follow_up_of } : {}), competition: c })),
    ...baseline.filter((b) => b.id.startsWith('B')).map((b) => ({ set: 'baseline' as const, id: b.id, prompt: b.prompt, surface: b.surface, baseline: b })),
  ];
}
