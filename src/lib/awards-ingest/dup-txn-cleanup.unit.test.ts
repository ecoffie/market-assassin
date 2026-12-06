import { describe, expect, it } from 'vitest';
import { AWARDS_COLUMNS } from './awards-schema';
import { APPROVED, chooseKeepers, droppedExtra, filledColumns, LOAD_METADATA_COLUMNS, stripRowJson, fiscalYearOf, sampleRows, dupCleanupScript, dupSelectionSql, groupPairs, sourceTransactionId, verifyDupPopulation, type DupRow } from './dup-txn-cleanup';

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

describe('identical pairs across a fiscal-year boundary (1c dry run, 2026-11-29: 140/0/0 after the 1b fill)', () => {
  // Same action_date / mod / amount, different fiscal_year partitions: the 1b fill aligned dates on pairs that were redated.
  const spanning: DupRow[] = [
    r('TXN_GGGGGG', { fiscal_year: 2025, action_date: '2025-10-02', obligation: '75.00', row_fp: '-5' }),
    r('TXN_GGGGGG', { fiscal_year: 2026, action_date: '2025-10-02', obligation: '75.00', row_fp: '40' }),
  ];
  it('fiscalYearOf: FY starts Oct 1', () => {
    expect(fiscalYearOf('2025-10-02')).toBe(2026);
    expect(fiscalYearOf('2025-09-30')).toBe(2025);
  });
  it('is reported as its own class, identical_core_spans_fy', () => {
    expect(verifyDupPopulation(spanning, { dupKeys: 1, extraObligation: '75.00' }).classes).toEqual({ identical_core_spans_fy: 1 });
  });
  it('keeps the copy in the fiscal year its action_date implies, even when it has the HIGHER fingerprint', () => {
    expect(chooseKeepers(groupPairs(spanning), new Map())).toEqual([{ txn_id: 'TXN_GGGGGG', keep_fp: '40', rule: 'identical_lowest_fingerprint' }]);
  });
  it('refuses when no copy sits in the right fiscal year', () => {
    const wrong = spanning.map((x) => ({ ...x, fiscal_year: 2024 }));
    expect(() => chooseKeepers(groupPairs(wrong), new Map())).toThrow(/no copy's fiscal_year matches/);
  });
});

describe('sampleRows (dry-run display)', () => {
  it('byte-identical copies: exactly ONE row is marked keep, and the pair says its copies are identical', () => {
    const pair = groupPairs([r('TXN_HHHHHH', { row_fp: '9' }), r('TXN_HHHHHH', { row_fp: '9' })])[0];
    const rows = sampleRows(pair, { txn_id: 'TXN_HHHHHH', keep_fp: '9', rule: 'identical_lowest_fingerprint' });
    expect(rows.filter((x) => x.keep)).toHaveLength(1);
    expect(rows.every((x) => x.byte_identical_copies)).toBe(true);
  });
});

describe('keeper = most complete copy; dropped_extra = 0 (JOB 34b, 2026-11-30)', () => {
  // 24 of 140 pairs differed only in exec_1..5 name/amount: one copy filled, the other null or ''. In 9 the old
  // lowest-fingerprint rule kept the EMPTY copy, so the cleanup would have deleted the executive data.
  const base = { txn_id: 'TXN_EXEC01', award_id: 'A', fiscal_year: 2026, action_date: '2026-03-01', mod_number: '0', obligation: '100.00' };
  const filled = { ...base, row_fp: '900', row_json: JSON.stringify({ txn_id: 'TXN_EXEC01', exec_1_name: 'Jane Roe', exec_1_amount: 250000, exec_2_name: '' }) };
  const empty = { ...base, row_fp: '-900', row_json: JSON.stringify({ txn_id: 'TXN_EXEC01', exec_1_name: null, exec_1_amount: null, exec_2_name: '' }) };
  it('filledColumns ignores null and empty strings', () => {
    expect([...filledColumns(filled)].sort()).toEqual(['exec_1_amount', 'exec_1_name', 'txn_id']);
    expect([...filledColumns(empty)]).toEqual(['txn_id']);
  });
  it('keeps the filled copy even though it has the HIGHER fingerprint (the old rule kept the empty one)', () => {
    const pairs = groupPairs([empty, filled]);
    const keepers = chooseKeepers(pairs, new Map());
    expect(keepers[0].keep_fp).toBe('900');
    expect(droppedExtra(pairs, keepers)).toEqual([]);
  });
  it('dropped_extra names the columns when a keeper lacks what the dropped copy holds', () => {
    const pairs = groupPairs([empty, filled]);
    expect(droppedExtra(pairs, [{ txn_id: 'TXN_EXEC01', keep_fp: '-900', rule: 'identical_lowest_fingerprint' }]))
      .toEqual([{ txn_id: 'TXN_EXEC01', columns: ['exec_1_amount', 'exec_1_name'], conflicts: [] }]);
  });
  it('two DIFFERENT filled values in the same column are a conflict, never silently dropped (Reviewer B on #2796)', () => {
    const other = { ...base, row_fp: '901', row_json: JSON.stringify({ txn_id: 'TXN_EXEC01', exec_1_name: 'John Doe', exec_1_amount: 250000, exec_2_name: '' }) };
    const pairs = groupPairs([filled, other]);
    const keepers = chooseKeepers(pairs, new Map());
    expect(droppedExtra(pairs, keepers)).toEqual([{ txn_id: 'TXN_EXEC01', columns: [], conflicts: ['exec_1_name'] }]);
  });
  it('a row without row_json is unknown content: refuse, never "nothing lost"', () => {
    const pairs = groupPairs([{ ...empty, row_json: undefined }, filled]);
    expect(() => droppedExtra(pairs, chooseKeepers(pairs, new Map()))).toThrow(/without row_json/);
  });
  it('the plan payload never carries whole rows', () => {
    expect(stripRowJson(groupPairs([empty, filled]))[0].rows.every((r) => !('row_json' in r))).toBe(true);
  });
});

describe('LOAD_METADATA_COLUMNS (excluded from the value-conflict check)', () => {
  it('is pinned: the awards schema has no load-metadata column today, so every column counts', () => {
    expect([...LOAD_METADATA_COLUMNS]).toEqual([]);
  });
  it('any column ever added to it must be a real awards column (no silent typo exemptions)', () => {
    const real = new Set(AWARDS_COLUMNS.map((c) => c.target));
    for (const c of LOAD_METADATA_COLUMNS) expect(real.has(c)).toBe(true);
  });
});
