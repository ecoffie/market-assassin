import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkFailureCase, FAILURE_CASES_PATH, loadFailureCases, mentions, replayObserved, validateFailureFile, type FailureFile } from './failure-cases';

const file = JSON.parse(readFileSync(FAILURE_CASES_PATH, 'utf8')) as FailureFile;

describe('ask-mindy failure cases (loop 2)', () => {
  it('the committed file is valid', () => {
    expect(validateFailureFile(file)).toEqual([]);
    expect(loadFailureCases().length).toBeGreaterThan(0);
  });

  it('covers every failure class Eric named', () => {
    const classes = new Set(file.cases.map((c) => c.failure_class));
    for (const k of ['wrong_tool_first', 'missed_field', 'hallucinated_number', 'invented_entity'] as const) expect(classes.has(k)).toBe(true);
  });

  // The core rule: a case that does not fail on its own recorded failure would not have caught it.
  for (const c of file.cases) {
    it(`${c.id}: its checks catch the recorded failure`, () => {
      const r = replayObserved(c);
      expect(r.caught, `${c.id} passes its own failing recording`).toBe(true);
    });
  }

  it('a grounded answer passes the same checks', () => {
    const c = { ask: 'Who should I contact at the Army about HVAC work at Fort Cavazos?', expect: { grounded_names: ['Fort Worth District'], grounded_figures: true } };
    const ok = checkFailureCase(c, [{ tool: 'search_federal_contacts', result_excerpt: 'USACE Fort Worth District, notice posted 2020-01-03' }], 'Contact the Fort Worth District about the notice posted 2020-01-03.');
    expect(ok.assertions.every((a) => a.pass)).toBe(true);
    const bad = checkFailureCase(c, [{ tool: 'search_federal_contacts', result_excerpt: 'MICC Fort Cavazos' }], 'Contact the Fort Worth District.');
    expect(bad.assertions.find((a) => a.id === 'grounded_names')?.pass).toBe(false);
  });

  it('a missed field is not applicable when the evidence no longer holds it (data moved), never a fail', () => {
    const c = { ask: 'q', expect: { required_if_in_evidence: [['Assurgent']] } };
    const r = checkFailureCase(c, [{ tool: 'find_opportunities', result_excerpt: 'Other Vendor LLC' }], 'No incumbent named.');
    expect(r.notApplicable).toBe(1);
    expect(r.assertions.every((a) => a.pass)).toBe(true);
  });

  it('matches whole words only', () => {
    expect(mentions('their names are listed', 'Ames')).toBe(false);
    expect(mentions('NASA Ames Research Center', 'Ames')).toBe(true);
    expect(mentions('the MICC–Fort Cavazos office', 'MICC')).toBe(true);
    expect(mentions('Portsmouth/Paducah Project Office', 'Portsmouth/Paducah')).toBe(true);
  });

  it('refuses an active case that is not a blocker, or recorded text with an email', () => {
    const base = file.cases[0];
    expect(validateFailureFile({ ...file, cases: [{ ...base, blocker: false }] })).toEqual([expect.stringContaining('blocker')]);
    expect(validateFailureFile({ ...file, cases: [{ ...base, observed: { ...base.observed, answer_excerpt: 'write to a.person@army.mil' } }] })).toEqual([expect.stringContaining('email')]);
  });
});
