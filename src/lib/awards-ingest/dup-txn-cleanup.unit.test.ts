import { describe, expect, it } from 'vitest';
import { APPROVED, chooseKeepers, dupCleanupScript, dupSelectionSql, groupPairs, sourceTransactionId, verifyDupPopulation, type DupRow } from './dup-txn-cleanup';

const A = '`p.d.awards`';
const r = (txn: string, o: Partial<DupRow> = {}): DupRow => ({
  txn_id: txn, award_id: `CONT_AWD_${txn}`, fiscal_year: 2026, action_date: '2026-03-01', mod_number: '0', obligation: '100.00', row_fp: '1', ...o,
});
// A tiny population: 2 identical pairs + 1 redated pair (spans FY). Approved = 3 keys, $350.00 extra.
const POP: DupRow[] = [
  r('TXN_AAAAAA', { row_fp: '50' }), r('TXN_AAAAAA', { row_fp: '-7' }),
  r('TXN_BBBBBB', { obligation: '200.00', row_fp: '9' }), r('TXN_BBBBBB', { obligation: '200.00', row_fp: '9' }),
  r('TXN_CCCCCC', { obligation: '50.00', fiscal_year: 2025, action_date: '2025-09-30', row_fp: '11' }),
  r('TXN_CCCCCC', { obligation: '50.00', fiscal_year: 2026, action_date: '2025-10-02', row_fp: '12' }),
];
const OK = { dupKeys: 3, extraObligation: '350.00' };

describe('APPROVED', () => {
  it('pins the population re-measured after the 1b fill: 140 pairs, $38,446,779.74 double-counted', () => {
    expect(APPROVED).toEqual({ dupKeys: 140, extraObligation: '38446779.74' });
  });
});

describe('verifyDupPopulation', () => {
  it('accepts exactly the approved population and reports classes', () => {
    const v = verifyDupPopulation(POP, OK);
    expect(v.extraObligation).toBe('350.00');
    expect(v.classes).toEqual({ identical_core: 2, redated_spans_fy: 1 });
  });
  it('refuses a drifted count, drifted dollars, a triple, differing amounts, a changed_same_date pair or a NULL fiscal year', () => {
    expect(() => verifyDupPopulation(POP, { dupKeys: 140, extraObligation: '350.00' })).toThrow(/3 duplicated txn_ids, approved 140/);
    expect(() => verifyDupPopulation(POP, { dupKeys: 3, extraObligation: '38462048.71' })).toThrow(/double-counted obligation 350.00/);
    expect(() => verifyDupPopulation([...POP, r('TXN_AAAAAA', { row_fp: '3' })], { dupKeys: 3, extraObligation: '450.00' })).toThrow(/not stored exactly twice/);
    expect(() => verifyDupPopulation([r('TXN_DDDDDD', { obligation: '1' }), r('TXN_DDDDDD', { obligation: '2' })], { dupKeys: 1, extraObligation: '1.00' })).toThrow(/differing obligations/);
    expect(() => verifyDupPopulation([r('TXN_EEEEEE', { mod_number: '0' }), r('TXN_EEEEEE', { mod_number: 'P1' })], { dupKeys: 1, extraObligation: '100.00' })).toThrow(/changed_same_date/);
    expect(() => verifyDupPopulation([r('TXN_FFFFFF', { fiscal_year: null }), r('TXN_FFFFFF')], { dupKeys: 1, extraObligation: '100.00' })).toThrow(/NULL fiscal_year/);
  });
});

describe('chooseKeepers', () => {
  const pairs = groupPairs(POP);
  it('identical: lowest fingerprint (signed 64-bit order); redated: the copy matching USASpending\'s current action_date', () => {
    const k = chooseKeepers(pairs, new Map([['TXN_CCCCCC', '2025-10-02']]));
    expect(k).toEqual([
      { txn_id: 'TXN_AAAAAA', keep_fp: '-7', rule: 'identical_lowest_fingerprint' },
      { txn_id: 'TXN_BBBBBB', keep_fp: '9', rule: 'identical_lowest_fingerprint' },
      { txn_id: 'TXN_CCCCCC', keep_fp: '12', rule: 'redated_matches_source', source_action_date: '2025-10-02' },
    ]);
  });
  it('a redated pair with no lookup, or a source date matching neither copy, refuses — never a guess', () => {
    expect(() => chooseKeepers(pairs, new Map())).toThrow(/no single copy matching USASpending's current action_date/);
    expect(() => chooseKeepers(pairs, new Map([['TXN_CCCCCC', '2025-11-15']]))).toThrow(/source action_date 2025-11-15/);
  });
  it('the source id is CONT_TX_ + txn_id', () => {
    expect(sourceTransactionId('9700_-NONE-_FA850124D0002_0_-NONE-_-NONE-')).toBe('CONT_TX_9700_-NONE-_FA850124D0002_0_-NONE-_-NONE-');
  });
});

describe('dupCleanupScript', () => {
  const pairs = groupPairs(POP);
  const sql = dupCleanupScript(A, pairs, chooseKeepers(pairs, new Map([['TXN_CCCCCC', '2025-10-02']])));
  it('one transaction: keepers to temp, delete all pinned rows, re-insert keepers, with exact asserts in order', () => {
    const steps = ['BEGIN TRANSACTION;', 'CREATE TEMP TABLE dup_keep', 'ASSERT (SELECT COUNT(*) FROM dup_keep) = 3', 'DELETE FROM `p.d.awards`',
      'ASSERT @@row_count = 6', 'INSERT INTO `p.d.awards` SELECT * FROM dup_keep;', 'ASSERT @@row_count = 3', 'COMMIT TRANSACTION;'];
    let at = -1;
    for (const s of steps) { const i = sql.indexOf(s, at + 1); expect(i, s).toBeGreaterThan(at); at = i; }
    expect(sql).toMatch(/\) = 3 AS 'dup cleanup: expected exactly one row per pinned txn_id afterwards'/);
  });
  it('bounded by the pinned ids AND their fiscal years; keepers by fingerprint; the same fingerprint expression as the selection', () => {
    expect(sql).toMatch(/fiscal_year IN \(2025, 2026\)\s+AND txn_id IN \('TXN_AAAAAA', 'TXN_BBBBBB', 'TXN_CCCCCC'\)/);
    expect(sql).toContain("STRUCT('TXN_CCCCCC' AS txn_id, '12' AS fp)");
    expect(sql).toContain('CAST(FARM_FINGERPRINT(TO_JSON_STRING(t)) AS STRING)');
    expect(dupSelectionSql(A)).toContain('CAST(FARM_FINGERPRINT(TO_JSON_STRING(t)) AS STRING) AS row_fp');
    expect(sql).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY t\.txn_id\) = 1;/); // byte-identical twins keep one
  });
  it('refuses unsafe literals and a missing keeper', () => {
    const bad = groupPairs([r("X'; DROP TABLE awards; --"), r("X'; DROP TABLE awards; --")]);
    expect(() => dupCleanupScript(A, bad, [{ txn_id: bad[0].txn_id, keep_fp: '1', rule: 'identical_lowest_fingerprint' }])).toThrow(/unsafe txn_id/);
    expect(() => dupCleanupScript(A, pairs, [])).toThrow(/keeper is required/);
  });
});
