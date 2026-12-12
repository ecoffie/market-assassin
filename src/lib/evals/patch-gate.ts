/**
 * Loop 2, step 5: keep or drop a candidate harness patch (docs/agents/harness-improvement-loop.md).
 *
 * A candidate is ONE change to the loop around the model (an instruction, the tool order, a retry rule) proposed by an
 * optimizer such as DSPy GEPA or by a second model. It is only a draft. This gate decides whether the draft is worth a
 * PR, from two runs of the SAME frozen suite on the SAME config: before (main) and after (the patch).
 *
 * KEEP only when every rule holds:
 *   1. The patch touches only files a harness patch may change (`HARNESS_PATCH_PATHS`), and none of the golden set,
 *      baselines, graders or this gate (`GOLDEN_PROTECTED_PATHS`). Production config, migrations and env files are
 *      outside the allowlist, so they are refused too.
 *   2. Both runs graded the same frozen cases (same case-input fingerprint), neither stopped early.
 *   3. No blocker case that passed before is anything but a pass after (fail, error, ungraded or missing all count).
 *   4. No other case regressed either (strict, #2970's "no regression on any scenario").
 *   5. Cost per case is not worse when both are measured; unmeasured cost is never read as $0, so it blocks.
 *   6. At least one case improved: a patch that changes nothing is not worth a review.
 * Anything else is DROP, with every reason. KEEP still only means "open a draft PR": a person merges.
 */
import type { SuiteRun } from './types';
import { compareToBaseline, toBaseline } from './harness';
import { GOLDEN_PROTECTED_PATHS } from './golden';

/** Where a loop-2 patch may write: the Ask Mindy instructions and tool routing, and the extraction prompts. */
export const HARNESS_PATCH_PATHS: readonly RegExp[] = [
  /^src\/lib\/ask-mindy\/research-mode\.ts$/,
  /^src\/lib\/ask-mindy\/answer-trust-rules\.ts$/,
  /^src\/lib\/chat\/ask-mindy-rules\.ts$/,
  /^src\/lib\/chat\/tool-selection\.ts$/,
  /^src\/lib\/proposal\/compliance-matrix\.ts$/,
];

export interface PatchDecision {
  keep: boolean;
  reasons: string[];
  improved: string[];
  regressed: string[];
  blockerRegressed: string[];
  cost: { before: number | null; after: number | null };
}

const caseIdsFingerprint = (r: SuiteRun) => r.fingerprint?.cases ? JSON.stringify(r.fingerprint.cases) : null;

function meanCost(r: SuiteRun): number | null {
  if (!r.results.length || r.results.some((x) => x.cost_usd == null || (x.cost_unmeasured_runs ?? 0) > 0)) return null;
  return r.results.reduce((a, x) => a + (x.cost_usd as number), 0) / r.results.length;
}

export function decidePatch(input: { before: SuiteRun; after: SuiteRun; changedPaths: string[]; costTolerance?: number }): PatchDecision {
  const { before, after } = input;
  const reasons: string[] = [];

  // 1. Where the patch writes.
  if (!input.changedPaths.length) reasons.push('the patch changes no file');
  for (const p of input.changedPaths) {
    if (GOLDEN_PROTECTED_PATHS.some((re) => re.test(p))) reasons.push(`touches a protected path (golden set, baseline, grader or gate): ${p}`);
    else if (!HARNESS_PATCH_PATHS.some((re) => re.test(p))) reasons.push(`outside the harness-patch allowlist: ${p}`);
  }

  // 2. Same frozen cases, complete runs.
  if (before.suite !== after.suite) reasons.push(`different suites: ${before.suite} vs ${after.suite}`);
  if (before.config !== after.config) reasons.push(`different configs: ${before.config} vs ${after.config}`);
  if (before.runs_per_case !== after.runs_per_case) reasons.push(`different runs per case: ${before.runs_per_case} vs ${after.runs_per_case}`);
  const fb = caseIdsFingerprint(before), fa = caseIdsFingerprint(after);
  if (!fb || !fa) reasons.push('a run has no case fingerprint: cannot prove both graded the same frozen cases');
  else if (fb !== fa) reasons.push('the runs graded different case sets');
  const caseHashes = (r: SuiteRun) => Object.entries(r.fingerprint?.prompts ?? {}).filter(([k]) => k.startsWith('case:')).sort().map(([k, v]) => `${k}=${v}`).join('|');
  if (before.fingerprint && after.fingerprint && caseHashes(before) !== caseHashes(after)) reasons.push('a case question or expected answer differs between the runs (golden set moved)');
  if (before.stopped) reasons.push(`the before run stopped: ${before.stopped}`);
  if (after.stopped) reasons.push(`the after run stopped: ${after.stopped}`);

  // 3-4. Regressions, blockers first.
  const cmp = compareToBaseline(toBaseline(before), after);
  const regressed = cmp.regressions.map((r) => r.id);
  const blockerRegressed = cmp.regressions.filter((r) => r.blocker).map((r) => r.id);
  if (blockerRegressed.length) reasons.push(`blocker regression: ${blockerRegressed.join(', ')}`);
  const other = regressed.filter((id) => !blockerRegressed.includes(id));
  if (other.length) reasons.push(`regression: ${other.join(', ')}`);

  // 5. Cost.
  const cb = meanCost(before), ca = meanCost(after);
  const tol = input.costTolerance ?? 0;
  if (ca === null || cb === null) reasons.push('cost per case unmeasured in a run: cannot show the patch is not more expensive');
  else if (ca > cb * (1 + tol)) reasons.push(`cost per case rose: $${cb.toFixed(4)} → $${ca.toFixed(4)}`);

  // 6. Something got better.
  const improved = [...cmp.improvements];
  if (!improved.length) reasons.push('no case improved');

  return { keep: reasons.length === 0, reasons, improved, regressed, blockerRegressed, cost: { before: cb, after: ca } };
}
