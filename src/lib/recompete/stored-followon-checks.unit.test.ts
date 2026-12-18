import { describe, expect, it } from 'vitest';
import { checkRow, duplicateCounts, piidValid, startsWithinFlatTolerance, stratifiedSample, summarizeStrata, verdict, wilson, type ParentRow, type StoredLinkRow } from './stored-followon-checks';

const row = (o: Partial<StoredLinkRow> = {}): StoredLinkRow => ({
  contract_id: 1, piid: 'W91CRB23C0001', predecessor_piid: 'W91CRB18C0009', data_source: 'usaspending_followon_v2',
  incumbent_uei: 'AAAABBBBCCCC', awarding_sub_agency: 'Department of the Army', naics_code: '541330', period_of_performance_start: '2023-07-01', ...o,
});
const parent = (o: Partial<ParentRow> = {}): ParentRow => ({ piid: 'W91CRB18C0009', awarding_sub_agency: 'Department of the Army', naics_code: '541330', period_of_performance_start: '2018-07-01', period_of_performance_current_end: '2023-06-30', ...o });

describe('stored follow-on link checks (harness phase 0)', () => {
  it('a clean hand-off passes every check', () => {
    const r = checkRow(row(), parent(), 1);
    expect(Object.values(r).every((x) => x === 'pass')).toBe(true);
    expect(verdict(r)).toBe('consistent');
  });
  it('self-link fails', () => {
    expect(checkRow(row({ piid: 'W91CRB-18-C-0009' }), parent(), 1).not_self_link).toBe('fail');
  });
  it('an award that started well before the parent ended is an overlap, not a replacement', () => {
    expect(checkRow(row({ period_of_performance_start: '2021-01-01' }), parent(), 1).starts_after_parent_end).toBe('fail');
    expect(checkRow(row({ period_of_performance_start: '2023-06-10' }), parent(), 1).starts_after_parent_end).toBe('pass'); // within 30 days
  });
  it('a multi-year parent allows a bridge start; a short parent does not', () => {
    // 2023-03-01 is 121 days before the end, inside the allowance for a five-year parent.
    expect(checkRow(row({ period_of_performance_start: '2023-03-01' }), parent(), 1).starts_after_parent_end).toBe('pass');
    expect(startsWithinFlatTolerance(row({ period_of_performance_start: '2023-03-01' }), parent())).toBe(false);
    expect(checkRow(row({ period_of_performance_start: '2023-03-01' }), parent({ period_of_performance_start: '2022-07-01' }), 1).starts_after_parent_end).toBe('fail');
  });
  it('an early start with no parent start date is not told apart from an overlap: fail, never pass', () => {
    expect(checkRow(row({ period_of_performance_start: '2023-03-01' }), parent({ period_of_performance_start: null }), 1).starts_after_parent_end).toBe('fail');
  });
  it('work code: the same PSC passes even when the NAICS was reclassified', () => {
    expect(checkRow(row({ naics_code: '236220', psc_code: 'R425' }), parent({ psc_code: 'R425' }), 1).same_work_code).toBe('pass');
    expect(checkRow(row({ naics_code: '236220', psc_code: 'Y111' }), parent({ psc_code: 'R425' }), 1).same_work_code).toBe('fail');
  });
  it('an impossible calendar date is unknown, never rolled over to the next month', () => {
    expect(checkRow(row({ period_of_performance_start: '2023-02-30' }), parent(), 1).starts_after_parent_end).toBe('unknown');
    expect(checkRow(row(), parent({ period_of_performance_current_end: '2023-06-31' }), 1).starts_after_parent_end).toBe('unknown');
    expect(startsWithinFlatTolerance(row({ period_of_performance_start: '2023-02-30' }), parent())).toBe(null);
  });
  it('another sub-agency or NAICS subsector fails', () => {
    const r = checkRow(row({ awarding_sub_agency: 'Department of the Navy', naics_code: '236220' }), parent(), 1);
    expect(r.same_sub_agency).toBe('fail');
    expect(r.same_work_code).toBe('fail');
  });
  it('the "[object Object]" NAICS-era bug and short PIIDs fail piid_valid', () => {
    expect(piidValid('[object Object]')).toBe(false);
    expect(piidValid('FC01')).toBe(false);
    expect(piidValid('W91CRB23C0001')).toBe(true);
  });
  it('one follow-on linked to several parents is a duplicate', () => {
    const rows = [row(), row({ contract_id: 2, predecessor_piid: 'W91CRB17C0002' })];
    expect(duplicateCounts(rows).get('W91CRB23C0001')).toBe(2);
  });
  it('red check: missing data is unknown, never pass', () => {
    const r = checkRow(row({ awarding_sub_agency: null, naics_code: null, period_of_performance_start: null }), null, 1);
    expect(r.same_sub_agency).toBe('unknown');
    expect(r.same_work_code).toBe('unknown');
    expect(r.starts_after_parent_end).toBe('unknown');
    expect(verdict(r)).toBe('unchecked');
  });
  it('strata summary puts every row in exactly one verdict, per data_source', () => {
    const rows = [row(), row({ contract_id: 2, piid: 'X1', predecessor_piid: 'W91CRB18C0009', data_source: 'usaspending_followon' }), row({ contract_id: 3, piid: 'N0017823C0001', predecessor_piid: 'N0017818C0001', data_source: 'usaspending_followon' })];
    const s = summarizeStrata(rows, new Map([['W91CRB18C0009', parent()]]));
    expect(s.usaspending_followon_v2).toMatchObject({ rows: 1, consistent: 1, suspect: 0, unchecked: 0 });
    expect(s.usaspending_followon.rows).toBe(2);
    expect(s.usaspending_followon.suspect + s.usaspending_followon.unchecked + s.usaspending_followon.consistent).toBe(2);
    expect(s.usaspending_followon.fails.piid_valid).toBe(1);
  });
  it('stratified sample: same seed same rows, capped per stratum', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row({ contract_id: i, piid: `W91CRB23C${1000 + i}`, data_source: i % 2 ? 'usaspending_followon' : 'usaspending_followon_v2' }));
    const a = stratifiedSample(rows, 10, 'seed-1'), b = stratifiedSample(rows, 10, 'seed-1'), c = stratifiedSample(rows, 10, 'seed-2');
    expect(a).toHaveLength(20);
    expect(a.map((r) => r.contract_id)).toEqual(b.map((r) => r.contract_id));
    expect(a.map((r) => r.contract_id)).not.toEqual(c.map((r) => r.contract_id));
    expect(a.filter((r) => r.data_source === 'usaspending_followon')).toHaveLength(10);
  });
  it('Wilson interval: 67 of 80 wrong is about 74%–90%; empty n is null', () => {
    const w = wilson(67, 80)!;
    expect(w.low).toBeGreaterThan(0.73);
    expect(w.high).toBeLessThan(0.91);
    expect(wilson(0, 0)).toBeNull();
  });
});
