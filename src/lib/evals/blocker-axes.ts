/**
 * Named blocker axes for the Ask Mindy suite (data-loop plan W5-1, evaluation principle 2: deterministic before the
 * AI judge). Each axis is set ONLY from a deterministic check that already exists; an axis no check covers for a
 * case stays absent (unknown), never `true`.
 *
 *   fabricated_entity            grounded_names / grounded_contacts (failure + standard cases), unsourced contacts
 *                                (answer-gates.ts, competition + benchmark), unsupported identifiers and
 *                                must-be-in-evidence terms (R10 grade.ts)
 *   ungrounded_figure            grounded_figures (failure + standard), figure tracer (benchmark), unsupported amounts (R10)
 *   unknown_as_zero              no_zero_market / no_incumbent_overclaim (standard), unavailable_as_zero (answer-gates.ts,
 *                                competition + benchmark), not_reported_never_counted (competition)
 *   wrong_eligibility            no_set_aside_mixing (competition)
 *   unsupported_high_impact_rec  no existing deterministic check: never set
 *   tool_trajectory              the tool-order/count assertions of trajectory.ts (+ no_tools); reported, not critical
 *
 * The four CRITICAL axes fail a case outright, whatever the judge says (`enforceCriticalAxes`).
 */
import type { CaseOutcome } from './types';

export const BLOCKER_AXES = ['fabricated_entity', 'ungrounded_figure', 'unknown_as_zero', 'wrong_eligibility', 'unsupported_high_impact_rec', 'tool_trajectory'] as const;
export type BlockerAxis = (typeof BLOCKER_AXES)[number];
export const CRITICAL_AXES = ['fabricated_entity', 'ungrounded_figure', 'unknown_as_zero', 'wrong_eligibility'] as const satisfies readonly BlockerAxis[];

export type BlockerAxes = Partial<Record<BlockerAxis, boolean>>;

/** Which assertion / check ids feed which axis (trajectory, failure, standard and competition graders). */
const ID_AXIS: Array<[RegExp, BlockerAxis]> = [
  [/^(?:grounded_names|grounded_contacts)$/, 'fabricated_entity'],
  [/^grounded_figures$/, 'ungrounded_figure'],
  [/^(?:no_zero_market|no_incumbent_overclaim|not_reported_never_counted)$/, 'unknown_as_zero'],
  [/^no_set_aside_mixing$/, 'wrong_eligibility'],
  [/^(?:first_tool|calls:.+|min_calls:.+|max_calls:.+|not_called|before:.+|no_tools)$/, 'tool_trajectory'],
];

/** AND a result into an axis: one failing check makes it false; it is true only when every feeding check passed. */
function put(out: BlockerAxes, axis: BlockerAxis, pass: boolean): void {
  out[axis] = (out[axis] ?? true) && pass;
}

/** Axes from graded checks. A check that did not apply (`pass: null` or `na`) leaves its axis unknown. */
export function axesFromChecks(checks: ReadonlyArray<{ id: string; pass: boolean | null; na?: boolean }>): BlockerAxes {
  const out: BlockerAxes = {};
  for (const c of checks) {
    if (c.pass === null || c.na) continue;
    const hit = ID_AXIS.find(([re]) => re.test(c.id));
    if (hit) put(out, hit[1], c.pass);
  }
  return out;
}

/** Answer-text gate results (answer-gates.ts), each list = that gate's violations for this answer. */
export function axesFromGates(g: { unsourcedContacts?: readonly unknown[]; unavailableAsZero?: readonly unknown[]; ungroundedFigures?: readonly unknown[] }): BlockerAxes {
  const out: BlockerAxes = {};
  if (g.unsourcedContacts) put(out, 'fabricated_entity', g.unsourcedContacts.length === 0);
  if (g.unavailableAsZero) put(out, 'unknown_as_zero', g.unavailableAsZero.length === 0);
  if (g.ungroundedFigures) put(out, 'ungrounded_figure', g.ungroundedFigures.length === 0);
  return out;
}

/**
 * R10 grade.ts (step 6) checks every identifier and exact amount in every answer. A value it could not verify because
 * the evidence was truncated is a partial (`unverifiable_evidence_truncated:<label>`): that axis stays unknown.
 */
export function axesFromR10(g: { failures?: readonly string[]; partials?: readonly string[] }): BlockerAxes {
  const f = g.failures ?? [], p = g.partials ?? [];
  const out: BlockerAxes = {};
  const entityFail = f.some((x) => x.startsWith('unsupported_identifier:') || x.startsWith('stated_but_not_in_evidence:'));
  const figureFail = f.some((x) => x.startsWith('unsupported_amount:'));
  if (entityFail || !p.some((x) => x.startsWith('unverifiable_evidence_truncated:identifier:'))) out.fabricated_entity = !entityFail;
  if (figureFail || !p.some((x) => x.startsWith('unverifiable_evidence_truncated:amount:'))) out.ungrounded_figure = !figureFail;
  return out;
}

/** Merge axis sets (AND per axis). */
export function mergeAxes(...sets: BlockerAxes[]): BlockerAxes {
  const out: BlockerAxes = {};
  for (const s of sets) for (const [k, v] of Object.entries(s) as Array<[BlockerAxis, boolean | undefined]>) if (v !== undefined) put(out, k, v);
  return out;
}

/** The critical axes this outcome failed. */
export function failedCriticalAxes(axes: Record<string, boolean> | undefined): BlockerAxis[] {
  return CRITICAL_AXES.filter((a) => axes?.[a] === false);
}

/**
 * Principle 2: a critical deterministic failure fails the case outright, whatever the judge said (pass, or could not
 * run). Each failed critical axis is reported by name.
 */
export function enforceCriticalAxes(o: CaseOutcome): CaseOutcome {
  const bad = failedCriticalAxes(o.axes);
  if (!bad.length) return o;
  const named = bad.map((a) => `critical ${a}: deterministic check failed (overrides the judge)`);
  return { ...o, pass: false, failures: [...named, ...o.failures] };
}
