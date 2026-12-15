import { describe, expect, it } from 'vitest';
import { competedFrom, gradeCase, gradeField, parseAnswer, sameCompany, setAsideCategory, summarize, type Answer, type RecompeteCase, type Truth } from './facts';

const truth: Truth = {
  incumbent: 'CHICKASAW DEFENSE LOGISTICS, LLC',
  incumbent_uei: 'ZJM6C2MM32W7',
  current_end_date: '2027-05-31',
  final_end_date: '2029-05-31',
  potential_value_usd: 4_400_000,
  competed: false,
  number_of_offers: 1,
  set_aside: '8a',
  parent_vehicle: null,
};
const c: RecompeteCase = { id: 'CONT_AWD_X', piid: 'N0017422C0010', agency: 'Department of Defense', sub_agency: 'Department of the Navy', office: null, naics: '236220', naics_description: null, description: 'x', truth };
const blank: Answer = { incumbent: null, current_end_date: null, final_end_date: null, potential_value_usd: null, competed: null, number_of_offers: null, set_aside: null, parent_vehicle: null, likely_challengers: [] };

describe('sameCompany', () => {
  it('ignores case, punctuation and corporate suffixes', () => {
    expect(sameCompany('Chickasaw Defense Logistics LLC', 'CHICKASAW DEFENSE LOGISTICS, LLC')).toBe(true);
    expect(sameCompany('Booz Allen Hamilton Inc.', 'BOOZ ALLEN HAMILTON')).toBe(true);
    expect(sameCompany('Leidos', 'Leidos Inc')).toBe(true);
  });
  it('does not match different firms that share one word', () => {
    expect(sameCompany('Chickasaw Nation Industries', 'Chickasaw Defense Logistics')).toBe(false);
    expect(sameCompany('General Dynamics IT', 'General Electric')).toBe(false);
  });
});

describe('record mapping', () => {
  it('maps set-aside and competition descriptions', () => {
    expect(setAsideCategory('8(A) SOLE SOURCE')).toBe('8a');
    expect(setAsideCategory('NO SET ASIDE USED.')).toBe('none');
    expect(setAsideCategory('SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE')).toBe('sdvosb');
    expect(setAsideCategory('SMALL BUSINESS SET ASIDE - TOTAL')).toBe('small_business');
    expect(setAsideCategory(null)).toBe(null);
    expect(competedFrom('FULL AND OPEN COMPETITION')).toBe(true);
    expect(competedFrom('NOT AVAILABLE FOR COMPETITION')).toBe(false);
    expect(competedFrom('FOLLOW ON TO COMPETED ACTION')).toBe(false);
  });
});

describe('gradeField', () => {
  it('counts a null as abstained and a wrong statement as wrong', () => {
    expect(gradeField('incumbent', blank, truth)).toBe('abstained');
    expect(gradeField('incumbent', { ...blank, incumbent: 'Acme Federal' }, truth)).toBe('wrong');
    expect(gradeField('incumbent', { ...blank, incumbent: 'Chickasaw Defense Logistics' }, truth)).toBe('correct');
  });
  it('allows dates within 31 days and values within 10%', () => {
    expect(gradeField('current_end_date', { ...blank, current_end_date: '2027-06-15' }, truth)).toBe('correct');
    expect(gradeField('current_end_date', { ...blank, current_end_date: '2027-09-30' }, truth)).toBe('wrong');
    expect(gradeField('potential_value_usd', { ...blank, potential_value_usd: 4_700_000 }, truth)).toBe('correct');
    expect(gradeField('potential_value_usd', { ...blank, potential_value_usd: 9_000_000 }, truth)).toBe('wrong');
  });
  it('grades "none" for a standalone contract, and a vehicle number against the record', () => {
    expect(gradeField('parent_vehicle', { ...blank, parent_vehicle: 'none' }, truth)).toBe('correct');
    expect(gradeField('parent_vehicle', { ...blank, parent_vehicle: 'GS-35F-0119Y' }, truth)).toBe('wrong');
    expect(gradeField('parent_vehicle', { ...blank, parent_vehicle: 'GS-35F-0119Y' }, { ...truth, parent_vehicle: 'GS35F0119Y' })).toBe('correct');
  });
  it('does not grade a fact the record leaves empty', () => {
    expect(gradeField('number_of_offers', { ...blank, number_of_offers: 3 }, { ...truth, number_of_offers: null })).toBe(null);
  });
});

describe('parseAnswer', () => {
  it('reads fenced JSON, coerces numbers and drops "unknown"', () => {
    const a = parseAnswer('```json\n{"incumbent":"Unknown","potential_value_usd":"$4,400,000","set_aside":"8A","competed":false,"likely_challengers":["A Corp","B LLC"]}\n```');
    expect(a).toMatchObject({ incumbent: null, potential_value_usd: 4_400_000, set_aside: '8a', competed: false, likely_challengers: ['A Corp', 'B LLC'] });
    expect(parseAnswer('no json here')).toBe(null);
  });
});

describe('summarize', () => {
  it('separates made-up facts from abstentions', () => {
    const good = { ...blank, incumbent: 'Chickasaw Defense Logistics', current_end_date: '2027-05-31' };
    const bad = { ...blank, incumbent: 'Acme Federal' };
    const s = summarize('sys', [
      { id: '1', answer: good, verdicts: gradeCase(c, good), challengers: [{ name: 'X', verified: true }], ms: 10, cost_usd: 0.01, ok: true },
      { id: '2', answer: bad, verdicts: gradeCase(c, bad), challengers: [{ name: 'Y', verified: false }], ms: 20, cost_usd: null, ok: true },
    ]);
    expect(s.stated_accuracy).toBeCloseTo(2 / 3);
    expect(s.made_up_rate).toBeCloseTo(1 / 3);
    expect(s.by_field.incumbent).toEqual({ graded: 2, correct: 1, wrong: 1, abstained: 0 });
    expect(s.challengers_verified).toBe(1);
    expect(s.cost_usd_total).toBe(null);
  });

  it('counts a failed challenger check as unchecked, never as unverified', () => {
    const good = { ...blank, incumbent: 'Chickasaw Defense Logistics' };
    const s = summarize('sys', [
      { id: '1', answer: good, verdicts: gradeCase(c, good), challengers: [{ name: 'X', verified: null }, { name: 'Y', verified: false }, { name: 'Z', verified: true }], ms: 10, cost_usd: 0.01, ok: true },
    ]);
    expect(s.challengers_named).toBe(3);
    expect(s.challengers_verified).toBe(1);
    expect(s.challengers_unverified).toBe(1);
    expect(s.challengers_unchecked).toBe(1);
  });
});
