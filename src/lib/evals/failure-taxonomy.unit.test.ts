import { describe, expect, it } from 'vitest';
import {
  ACTIVE_TAXONOMY_VERSION,
  EARLIEST_WRONG_STEPS,
  FAILURE_CLASSES,
  OTHER_UNCLASSIFIED,
  VERDICTS,
  validateLabel,
  validateTaxonomy,
  type FailureClass,
  type FailureLabel,
} from './failure-taxonomy';

/** Data-loop plan W4-0: open coding first; classes are frozen later (W4-3) from labelled answers. */

const cls = (over: Partial<FailureClass> = {}): FailureClass => ({
  id: 'invented_entity', definition: 'Names an office or company absent from the evidence.', severity: 'blocker', deterministic_eligible: true, ...over,
});
const label = (over: Partial<FailureLabel> = {}): FailureLabel => ({
  verdict: 'fail', failure_class: null, earliest_wrong_step: 'grounding_entity', taxonomy_version: ACTIVE_TAXONOMY_VERSION, ...over,
});
const errorsOf = (r: ReturnType<typeof validateLabel>) => (r.ok ? [] : r.errors);

describe('failure taxonomy registry (open_coding_v0)', () => {
  it('starts in open coding with no engineer-authored classes', () => {
    expect(ACTIVE_TAXONOMY_VERSION).toBe('open_coding_v0');
    expect(FAILURE_CLASSES).toEqual([]);
    expect(validateTaxonomy(FAILURE_CLASSES)).toEqual({ ok: true });
  });

  it('exports the earliest-wrong-step and verdict enums from the plan', () => {
    expect([...EARLIEST_WRONG_STEPS]).toEqual([
      'routing', 'tool_args', 'tool_failure_recovery', 'evidence_coverage', 'grounding_number',
      'grounding_entity', 'eligibility_logic', 'synthesis_recommendation', 'premature_stop', 'unknown',
    ]);
    expect([...VERDICTS]).toEqual(['pass', 'fail', 'cannot_verify']);
  });
});

describe('validateTaxonomy', () => {
  it('accepts well-formed classes', () => {
    expect(validateTaxonomy([cls(), cls({ id: 'missed_incumbent', severity: 'non_blocker', deterministic_eligible: false })])).toEqual({ ok: true });
  });
  it('rejects duplicate ids', () => {
    const r = validateTaxonomy([cls(), cls()]);
    expect(r.ok).toBe(false);
    expect(errorsOf(r).join()).toMatch(/duplicate id/);
  });
  it('rejects an empty id or definition', () => {
    expect(errorsOf(validateTaxonomy([cls({ id: ' ' })])).join()).toMatch(/id is empty/);
    expect(errorsOf(validateTaxonomy([cls({ definition: '' })])).join()).toMatch(/definition is empty/);
  });
  it('rejects an unknown severity and a non-boolean deterministic flag', () => {
    expect(errorsOf(validateTaxonomy([cls({ severity: 'critical' as never })])).join()).toMatch(/invalid severity/);
    expect(errorsOf(validateTaxonomy([cls({ deterministic_eligible: 'yes' as never })])).join()).toMatch(/deterministic_eligible/);
  });
  it('refuses other_unclassified as a declared class (it is the built-in escape hatch)', () => {
    expect(errorsOf(validateTaxonomy([cls({ id: OTHER_UNCLASSIFIED })])).join()).toMatch(/escape hatch/);
  });
});

describe('validateLabel', () => {
  it('open coding: a fail with a null class or other_unclassified is accepted', () => {
    expect(validateLabel(label())).toEqual({ ok: true });
    expect(validateLabel(label({ failure_class: OTHER_UNCLASSIFIED }))).toEqual({ ok: true });
  });
  it('accepts a clean pass and a cannot_verify', () => {
    expect(validateLabel(label({ verdict: 'pass', earliest_wrong_step: null }))).toEqual({ ok: true });
    expect(validateLabel(label({ verdict: 'cannot_verify', earliest_wrong_step: null }))).toEqual({ ok: true });
  });
  it('rejects an unknown verdict', () => {
    expect(errorsOf(validateLabel(label({ verdict: 'partial' }))).join()).toMatch(/unknown verdict/);
  });
  it('rejects an unknown earliest_wrong_step', () => {
    expect(errorsOf(validateLabel(label({ earliest_wrong_step: 'vibes' }))).join()).toMatch(/unknown earliest_wrong_step/);
  });
  it('rejects an unknown failure_class (none exist during open coding)', () => {
    expect(errorsOf(validateLabel(label({ failure_class: 'invented_entity' }))).join()).toMatch(/unknown failure_class/);
  });
  it('accepts a class that the given taxonomy declares', () => {
    expect(validateLabel(label({ failure_class: 'invented_entity' }), [cls()])).toEqual({ ok: true });
  });
  it('rejects a class on a pass', () => {
    expect(errorsOf(validateLabel(label({ verdict: 'pass', earliest_wrong_step: null, failure_class: OTHER_UNCLASSIFIED }))).join()).toMatch(/pass carries no failure_class/);
  });
  it('rejects a wrong step on a pass and a class on cannot_verify', () => {
    expect(errorsOf(validateLabel(label({ verdict: 'pass' }))).join()).toMatch(/pass carries no earliest_wrong_step/);
    expect(errorsOf(validateLabel(label({ verdict: 'cannot_verify', failure_class: OTHER_UNCLASSIFIED }))).join()).toMatch(/cannot_verify carries no failure_class/);
  });
  it('a fail must name its earliest wrong step ("unknown" allowed)', () => {
    expect(errorsOf(validateLabel(label({ earliest_wrong_step: null }))).join()).toMatch(/names its earliest_wrong_step/);
    expect(validateLabel(label({ earliest_wrong_step: 'unknown' }))).toEqual({ ok: true });
  });
  it('rejects a label written against a taxonomy version that is not active', () => {
    expect(errorsOf(validateLabel(label({ taxonomy_version: 'v1.0' }))).join()).toMatch(/not the active/);
  });
});
