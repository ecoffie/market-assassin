/**
 * Ask Mindy failure taxonomy registry (data-loop plan W4-0, §1.3 item 2).
 *
 * Open coding first, frozen classes later: during `open_coding_v0` there are NO engineer-authored classes. A reviewer
 * records a verdict, the earliest wrong step and a scrubbed free-text note; a failure carries no class (null) or the
 * escape hatch `other_unclassified`. After ~50 reviewed answers the recurring patterns are grouped into 6–10 classes
 * and frozen here as `v1.0` (W4-3). The review screen reads this module, so freezing v1.0 changes no route file.
 */

export const ACTIVE_TAXONOMY_VERSION = 'open_coding_v0' as const;
export type TaxonomyVersion = typeof ACTIVE_TAXONOMY_VERSION;

/** Where an answer first went wrong. `unknown` is a valid answer; it is never coerced to a real step. */
export const EARLIEST_WRONG_STEPS = [
  'routing',
  'tool_args',
  'tool_failure_recovery',
  'evidence_coverage',
  'grounding_number',
  'grounding_entity',
  'eligibility_logic',
  'synthesis_recommendation',
  'premature_stop',
  'unknown',
] as const;
export type EarliestWrongStep = (typeof EARLIEST_WRONG_STEPS)[number];

/** `cannot_verify` is unknown: never a pass and never a fail. */
export const VERDICTS = ['pass', 'fail', 'cannot_verify'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const SEVERITIES = ['blocker', 'non_blocker'] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface FailureClass {
  id: string;
  definition: string;
  severity: Severity;
  /** true when a code check (not a judge) can decide this class from the trace (W7A). */
  deterministic_eligible: boolean;
}

/** The escape hatch. Always accepted on a fail; never a member of FAILURE_CLASSES. */
export const OTHER_UNCLASSIFIED = 'other_unclassified' as const;

/** Empty during open coding: classes come from labelled answers, not from engineers. */
export const FAILURE_CLASSES: readonly FailureClass[] = [];

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

const result = (errors: string[]): ValidationResult => (errors.length ? { ok: false, errors } : { ok: true });
const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** A class list is valid when every id is unique and non-empty, every definition non-empty, every severity known. */
export function validateTaxonomy(classes: readonly FailureClass[]): ValidationResult {
  const errors: string[] = [];
  const seen = new Set<string>();
  classes.forEach((c, i) => {
    const at = `class[${i}]`;
    if (!isNonEmpty(c?.id)) errors.push(`${at}: id is empty`);
    else {
      if (seen.has(c.id)) errors.push(`${at}: duplicate id "${c.id}"`);
      seen.add(c.id);
      if (c.id === OTHER_UNCLASSIFIED) errors.push(`${at}: "${OTHER_UNCLASSIFIED}" is the built-in escape hatch, not a class`);
    }
    if (!isNonEmpty(c?.definition)) errors.push(`${at}: definition is empty`);
    if (!(SEVERITIES as readonly string[]).includes(c?.severity)) errors.push(`${at}: invalid severity "${String(c?.severity)}"`);
    if (typeof c?.deterministic_eligible !== 'boolean') errors.push(`${at}: deterministic_eligible must be a boolean`);
  });
  return result(errors);
}

export interface FailureLabel {
  verdict: string;
  failure_class: string | null;
  earliest_wrong_step: string | null;
  taxonomy_version: string;
}

/**
 * One reviewer label against the active taxonomy.
 * - verdict, earliest_wrong_step and failure_class must be known values (unknown ones are rejected, never mapped);
 * - a `pass` carries no class and no wrong step; a `cannot_verify` carries no class (unknown is not a failure);
 * - a `fail` names its earliest wrong step (`unknown` allowed) and, during open_coding_v0, may leave the class null
 *   or use `other_unclassified`; once classes are frozen, a fail must name one.
 */
export function validateLabel(label: FailureLabel, classes: readonly FailureClass[] = FAILURE_CLASSES): ValidationResult {
  const errors: string[] = [];
  const { verdict, failure_class: cls, earliest_wrong_step: step, taxonomy_version: version } = label;
  if (version !== ACTIVE_TAXONOMY_VERSION) errors.push(`taxonomy_version "${version}" is not the active "${ACTIVE_TAXONOMY_VERSION}"`);
  if (!(VERDICTS as readonly string[]).includes(verdict)) errors.push(`unknown verdict "${verdict}"`);
  if (step !== null && !(EARLIEST_WRONG_STEPS as readonly string[]).includes(step)) errors.push(`unknown earliest_wrong_step "${step}"`);
  if (cls !== null && cls !== OTHER_UNCLASSIFIED && !classes.some((c) => c.id === cls)) errors.push(`unknown failure_class "${cls}"`);

  if (verdict === 'pass') {
    if (cls !== null) errors.push('a pass carries no failure_class');
    if (step !== null) errors.push('a pass carries no earliest_wrong_step');
  } else if (verdict === 'cannot_verify') {
    if (cls !== null) errors.push('cannot_verify carries no failure_class (unknown is not a failure)');
  } else if (verdict === 'fail') {
    if (step === null) errors.push('a fail names its earliest_wrong_step (use "unknown" when it cannot be told)');
    if (cls === null && version !== 'open_coding_v0') errors.push('a fail names a failure_class once the taxonomy is frozen');
  }
  return result(errors);
}
