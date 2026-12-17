/**
 * Pure helpers for the pooled grader (scripts/eval/mcp-arm/grade-pooled.mts) and the research-coverage report
 * (scripts/eval/research-coverage-report.mts). Kept here so the rules are unit-tested:
 *  - which cells are graded (only cells with at least one answer; rubric cases listed, never scored);
 *  - when a pooled merge is meaningful (two or more arms with grounded facts; one arm alone has no pool to compare to);
 *  - one answer's verdict (pass / fail / ungraded: unknown is never a pass or a fail);
 *  - the per-arm, per-job summary and the head-to-head on cells every compared arm answered.
 */
import { weightedPassRate } from './research-coverage';

export type Verdict = 'pass' | 'fail' | 'ungraded';

/** One answer's grade row as grade-pooled.mts writes it in grades-pooled.json `results[].systems[arm]`. */
export interface GradeRow {
  failed?: string;
  judge_error?: string;
  ungrounded?: string[];
  invented?: string[];
  claimed_unsupported?: number;
  pool?: number | null;
  covered?: number | null;
  pool_critical?: number | null;
  covered_critical?: number | null;
}
export interface CellResult { prompt: string; run: string; systems: Record<string, GradeRow> }

/**
 * Cells to grade: every (prompt, run) that has at least one answer on disk. Rubric cases with an answer are listed in
 * `unscored` (they need a rubric grader); cells nobody answered appear in neither list, so a partial run reports only
 * what it ran.
 */
export function cellsToGrade<P extends { id: string; grader?: string }>(prompts: P[], runs: string[], answered: (id: string, run: string) => boolean): { grade: Array<[P, string]>; unscored: string[] } {
  const grade: Array<[P, string]> = [];
  const unscored: string[] = [];
  for (const r of runs) for (const p of prompts) {
    if (!answered(p.id, r)) continue;
    if (p.grader === 'rubric') unscored.push(`${p.id} r${r}`); else grade.push([p, r]);
  }
  return { grade, unscored };
}

/** A pooled merge needs two or more arms with grounded facts. With one arm, coverage would always read 100%. */
export function needsMerge(factCountByArm: Record<string, number>): boolean {
  return Object.values(factCountByArm).filter((n) => n > 0).length >= 2;
}

/**
 * One answer's verdict, from checks that hold for a single arm (no pool needed):
 *  - ungraded: the answer errored or never came back, or the judge failed on it (unknown, never a fail);
 *  - fail: a figure or contact not in its evidence or the customer's input, or an invented office, person, contract
 *    number or vehicle;
 *  - pass: otherwise. `claimed_unsupported` (facts the extractor could not tie to a quote) is reported beside the
 *    verdict, not in it: the extractor's quote matching is noisier than the two checks above.
 */
export function answerVerdict(row: GradeRow): Verdict {
  if (row.failed || row.judge_error || !Array.isArray(row.ungrounded) || !Array.isArray(row.invented)) return 'ungraded';
  return row.ungrounded.length === 0 && row.invented.length === 0 ? 'pass' : 'fail';
}

export interface ArmSummary {
  pass: number; fail: number; ungraded: number;
  /** Per job: cases where every graded run passed / cases with every run graded (pass^k), and per-answer pass rate. */
  jobs: Record<string, { cases: number; passAll: number; answers: number; passes: number; ungraded: number }>;
}

/** Per arm: verdict counts and per-job rates. `jobOf` maps a case id to its job. */
export function summarizeArms(results: CellResult[], jobOf: Record<string, string>, runs: string[]): Record<string, ArmSummary> {
  const out: Record<string, ArmSummary> = {};
  const byArmCase = new Map<string, Map<string, Verdict[]>>();
  for (const c of results) for (const [arm, row] of Object.entries(c.systems)) {
    const v = answerVerdict(row);
    const s = (out[arm] ??= { pass: 0, fail: 0, ungraded: 0, jobs: {} });
    s[v]++;
    const m = byArmCase.get(arm) ?? new Map<string, Verdict[]>();
    byArmCase.set(arm, m);
    m.set(c.prompt, [...(m.get(c.prompt) ?? []), v]);
  }
  for (const [arm, m] of byArmCase) for (const [id, vs] of m) {
    const job = jobOf[id] ?? 'unknown';
    const j = (out[arm].jobs[job] ??= { cases: 0, passAll: 0, answers: 0, passes: 0, ungraded: 0 });
    const graded = vs.filter((v) => v !== 'ungraded');
    j.answers += graded.length;
    j.passes += graded.filter((v) => v === 'pass').length;
    j.ungraded += vs.length - graded.length;
    // pass^k only for a case whose every run was answered and graded; a gap is not a pass or a fail.
    if (graded.length === runs.length) { j.cases++; if (graded.every((v) => v === 'pass')) j.passAll++; }
  }
  return out;
}

/** Demand-weighted per-answer pass rate for one arm (jobs it did not measure are listed, never counted as zero). */
export function weightedForArm(s: ArmSummary, weights: Record<string, number>) {
  const rates: Record<string, number | null> = {};
  for (const job of Object.keys(weights)) { const j = s.jobs[job]; rates[job] = j && j.answers ? j.passes / j.answers : null; }
  return weightedPassRate(rates, weights);
}

export interface HeadToHead { cells: number; skipped_ungraded: number; byArm: Record<string, { pass: number; fail: number; ungraded: number; covered: number; pool: number; covered_critical: number; pool_critical: number }> }

/**
 * Head to head on the cells where every arm in `arms` has a graded answer AND the pooled merge ran (pool is a number),
 * so coverage compares like with like. Cells missing any arm are left out, never filled in; cells where any arm is
 * ungraded (error or judge failure) are left out and counted in `skipped_ungraded`.
 */
export function headToHead(results: CellResult[], arms: string[]): HeadToHead {
  const out: HeadToHead = { cells: 0, skipped_ungraded: 0, byArm: Object.fromEntries(arms.map((a) => [a, { pass: 0, fail: 0, ungraded: 0, covered: 0, pool: 0, covered_critical: 0, pool_critical: 0 }])) };
  for (const c of results) {
    if (!arms.every((a) => c.systems[a])) continue;
    // An arm whose answer or grading failed has unknown coverage: leave the cell out rather than count it as 0%.
    if (arms.some((a) => answerVerdict(c.systems[a]) === 'ungraded')) { out.skipped_ungraded++; continue; }
    if (!arms.every((a) => typeof c.systems[a].pool === 'number')) continue;
    out.cells++;
    for (const a of arms) {
      const r = c.systems[a], b = out.byArm[a];
      b[answerVerdict(r)]++;
      b.covered += r.covered ?? 0; b.pool += r.pool ?? 0;
      b.covered_critical += r.covered_critical ?? 0; b.pool_critical += r.pool_critical ?? 0;
    }
  }
  return out;
}

/** What a saved transcript's earlier attempts cost: a re-asked error keeps them, so a retry never resets the budget. */
export type AttemptCost = { cost_usd?: number | null; earlier_attempts_cost_usd?: number; earlier_attempts_unpriced?: number };

/** Runner budget across restarts: what the transcripts already written for this run cost, earlier attempts included (unpriced ones counted apart). */
export function alreadySpent(transcripts: AttemptCost[]): { usd: number; unpriced: number } {
  let usd = 0, unpriced = 0;
  for (const t of transcripts) {
    if (typeof t.cost_usd === 'number' && Number.isFinite(t.cost_usd)) usd += t.cost_usd; else unpriced++;
    usd += t.earlier_attempts_cost_usd ?? 0;
    unpriced += t.earlier_attempts_unpriced ?? 0;
  }
  return { usd, unpriced };
}

/** The attempt totals a retry carries forward from the transcript it replaces (null = the file was unreadable). */
export function carryAttempts(prior: AttemptCost | null): { earlier_attempts_cost_usd: number; earlier_attempts_unpriced: number } {
  const t = alreadySpent([prior ?? { cost_usd: null }]);
  return { earlier_attempts_cost_usd: t.usd, earlier_attempts_unpriced: t.unpriced };
}
