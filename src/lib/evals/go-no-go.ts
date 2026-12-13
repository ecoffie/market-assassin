/**
 * Go / no-go for turning the Ask Mindy harness on in production (Eric 2026-12-13: "prove the harness works, test a
 * lot of cases ... then let's turn this on"). Two inputs, both from runs Eric makes himself:
 *   1. the gate run: `npm run eval -- --suite ask-mindy --configs <baseline>,<candidate>` (run-<config>.json per arm);
 *   2. the five A1 pass marks from scripts/eval/app-arm/report.mts --json (V1-V8 + B1-B7, judged).
 * GO needs both, complete: unknown is never a pass. A GO here is advice; the production flag still needs Eric's OK.
 */
import { compareToBaseline, toBaseline } from './harness';
import type { SuiteRun } from './types';

export interface GateVerdict {
  ok: boolean;
  lines: string[];
  blockers: { baseline: string; candidate: string };
  regressions: Array<{ id: string; blocker: boolean }>;
}

export interface MarksVerdict {
  all_pass: boolean;
  marks: Record<string, { pass: boolean; detail: string }>;
}

const blockerTally = (r: SuiteRun) => {
  const b = r.results.filter((x) => x.blocker);
  return { passed: b.filter((x) => x.pass === true).length, ungraded: b.filter((x) => x.pass === null).length, total: b.length };
};

/**
 * Gate run: the candidate may not fail a blocker the baseline passes, and every candidate blocker must be graded.
 * `required` (the frozen blocker ids) and `runs` make it check completeness too: a filtered or partial run (which
 * ends with stopped: null) must not read as clean because the missing blockers were never run.
 */
export function gateVerdict(baseline: SuiteRun | null, candidate: SuiteRun | null, opts: { required?: string[]; runs?: number } = {}): GateVerdict {
  if (!baseline || !candidate) {
    const missing = !baseline && !candidate ? 'not given (no run-<config>.json for either arm)' : `missing the ${!baseline ? 'baseline' : 'candidate'} arm`;
    return { ok: false, lines: [`gate run ${missing}`], blockers: { baseline: 'n/a', candidate: 'n/a' }, regressions: [] };
  }
  const c = compareToBaseline(toBaseline(baseline), candidate);
  const bt = blockerTally(baseline), ct = blockerTally(candidate);
  const lines: string[] = [];
  if (baseline.stopped) lines.push(`baseline run stopped: ${baseline.stopped}`);
  if (candidate.stopped) lines.push(`candidate run stopped: ${candidate.stopped}`);
  if (ct.ungraded) lines.push(`${ct.ungraded} candidate blocker(s) ungraded (error or incomplete): unknown is never a pass`);
  if (ct.total === 0) lines.push('no blocker cases in the candidate run');
  const blockerRegs = c.regressions.filter((r) => r.blocker);
  if (blockerRegs.length) lines.push(`blocker regressions (baseline passes, candidate does not): ${blockerRegs.map((r) => r.id).join(', ')}`);
  const other = c.regressions.filter((r) => !r.blocker);
  if (other.length) lines.push(`non-blocker regressions (reported, do not block): ${other.map((r) => r.id).join(', ')}`);
  const incomplete: string[] = [];
  for (const [name, r] of [['baseline', baseline], ['candidate', candidate]] as const) {
    const byId = new Map(r.results.map((x) => [x.id, x]));
    const missing = (opts.required ?? []).filter((id) => !byId.has(id));
    const short = opts.runs ? (opts.required ?? []).filter((id) => byId.has(id) && (byId.get(id)!.runs ?? 0) < opts.runs!) : [];
    const ungraded = (opts.required ?? []).filter((id) => byId.get(id)?.pass === null);
    if (missing.length) incomplete.push(`${name} missing ${missing.length} required case(s): ${missing.join(', ')}`);
    if (short.length) incomplete.push(`${name} has fewer than ${opts.runs} runs on: ${short.join(', ')}`);
    if (name === 'baseline' && ungraded.length) incomplete.push(`baseline ungraded on: ${ungraded.join(', ')} (no comparison possible)`);
  }
  lines.unshift(...incomplete);
  const ok = !baseline.stopped && !candidate.stopped && ct.ungraded === 0 && ct.total > 0 && blockerRegs.length === 0 && incomplete.length === 0;
  return {
    ok, lines,
    blockers: { baseline: `${bt.passed}/${bt.total}`, candidate: `${ct.passed}/${ct.total}` },
    regressions: c.regressions.map((r) => ({ id: r.id, blocker: r.blocker })),
  };
}

/**
 * Judged comparison coverage: every required prompt x run cell must be graded for both arms (no failed answer, no
 * judge error). The grader skips missing transcripts, so equal totals alone do not prove a complete comparison.
 */
export function judgedCoverage(
  results: Array<{ prompt: string; run: string | number; systems: Record<string, { failed?: unknown; judge_error?: unknown } | undefined> }>,
  arms: string[], prompts: string[], runs: number,
): string[] {
  const missing: string[] = [];
  for (const p of prompts) for (let n = 1; n <= runs; n++) for (const a of arms) {
    const cell = results.find((r) => r.prompt === p && String(r.run) === String(n))?.systems[a];
    if (!cell || cell.failed || cell.judge_error) missing.push(`${a} ${p} r${n}`);
  }
  return missing.length ? [`judged comparison incomplete: ${missing.length} cell(s) missing or failed (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''})`] : [];
}

/** Answer counts per arm must match: marks 1 and 3 sum facts over runs, so an arm with more runs looks better. */
export function unequalAnswers(baseline: number, candidate: number): string[] {
  return baseline !== candidate ? [`arms are not comparable: ${baseline} baseline answers vs ${candidate} candidate answers (facts are summed over runs)`] : [];
}

/** GO only when the gate run is clean and all five A1 marks pass on complete, graded answers. */
export function goNoGo(gate: GateVerdict, marks: MarksVerdict | null, extra: string[] = []): { go: boolean; reasons: string[] } {
  const reasons: string[] = [...extra];
  if (!gate.ok) reasons.push(`gate run: ${gate.lines.join('; ') || 'not clean'}`);
  if (!marks) reasons.push('pass marks: no verdict (grades-pooled.json missing, report failed, or an arm is missing)');
  else if (!marks.all_pass) {
    const failed = Object.entries(marks.marks).filter(([, v]) => !v.pass).map(([k, v]) => `${k} (${v.detail})`);
    reasons.push(failed.length ? `pass marks failed: ${failed.join('; ')}` : 'pass marks: all pass but some answers errored, re-run them');
  }
  return { go: reasons.length === 0, reasons };
}
