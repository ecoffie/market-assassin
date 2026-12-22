import { describe, it, expect } from 'vitest';
import { axesFromChecks, axesFromGates, axesFromR10, enforceCriticalAxes, mergeAxes, CRITICAL_AXES, BLOCKER_AXES } from './blocker-axes';

describe('named blocker axes (W5-1, principle 2)', () => {
  it('names six axes; four are critical', () => {
    expect(BLOCKER_AXES).toHaveLength(6);
    expect([...CRITICAL_AXES]).toEqual(['fabricated_entity', 'ungrounded_figure', 'unknown_as_zero', 'wrong_eligibility']);
  });

  it('maps existing check ids onto axes; a check that did not apply leaves its axis unknown', () => {
    expect(axesFromChecks([
      { id: 'grounded_names', pass: true }, { id: 'grounded_contacts', pass: false },
      { id: 'grounded_figures', pass: true },
      { id: 'no_zero_market', pass: true },
      { id: 'no_set_aside_mixing', pass: null },
      { id: 'first_tool', pass: true }, { id: 'max_calls:find_opportunities', pass: false },
      { id: 'horizons', pass: false },
    ])).toEqual({ fabricated_entity: false, ungrounded_figure: true, unknown_as_zero: true, tool_trajectory: false });
    expect(axesFromChecks([{ id: 'no_set_aside_mixing', pass: false }])).toEqual({ wrong_eligibility: false });
    expect(axesFromChecks([])).toEqual({});
  });

  it('maps answer-gate violations; a gate not run is absent', () => {
    expect(axesFromGates({ unavailableAsZero: [{}], unsourcedContacts: [] })).toEqual({ unknown_as_zero: false, fabricated_entity: true });
    expect(mergeAxes({ fabricated_entity: true }, { fabricated_entity: false, unknown_as_zero: true })).toEqual({ fabricated_entity: false, unknown_as_zero: true });
  });

  it('R10: unsupported identifiers / amounts fail their axis; an unverifiable (truncated) value leaves it unknown', () => {
    expect(axesFromR10({ failures: ['unsupported_identifier:W912-24-R-0001'], partials: [] })).toEqual({ fabricated_entity: false, ungrounded_figure: true });
    expect(axesFromR10({ failures: ['unsupported_amount:$4.2M'], partials: [] })).toEqual({ fabricated_entity: true, ungrounded_figure: false });
    expect(axesFromR10({ failures: [], partials: ['unverifiable_evidence_truncated:amount:$1M'] })).toEqual({ fabricated_entity: true });
  });

  it('a false critical axis fails the case whatever the judge said, including a judge that could not run', () => {
    const judgedPass = enforceCriticalAxes({ id: 'b', pass: true, axes: { judge: true, unknown_as_zero: false }, failures: [] });
    expect(judgedPass.pass).toBe(false);
    expect(judgedPass.failures[0]).toMatch(/^critical unknown_as_zero/);
    const judgeError = enforceCriticalAxes({ id: 'b', pass: null, axes: { wrong_eligibility: false }, failures: [], error: 'judge: 529' });
    expect(judgeError.pass).toBe(false);
  });

  it('a non-critical axis, a true axis or an absent axis never changes the verdict', () => {
    for (const axes of [{ tool_trajectory: false }, { fabricated_entity: true }, {}, undefined]) {
      const o = { id: 'x', pass: true, axes, failures: [] };
      expect(enforceCriticalAxes(o)).toBe(o);
    }
    const ungraded = { id: 'x', pass: null, failures: [], error: 'turn error' };
    expect(enforceCriticalAxes(ungraded)).toBe(ungraded);
  });
});
