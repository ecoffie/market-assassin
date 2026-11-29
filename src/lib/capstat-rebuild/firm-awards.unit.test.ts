import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { fetchFirmAwardHistory, firmAwardsSql, mapFirmAwardRow, type FirmAwardRow } from './firm-awards';

describe('firm award history SQL', () => {
  it('one row per award, each txn once, obligated = NET SUM, ceiling/current separate, UEI-scoped', () => {
    const q = firmAwardsSql('`t`');
    expect(q).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q).toMatch(/SUM\(obligation_amount\) AS obligated_net/);
    expect(q).toMatch(/GROUP BY award_id/);
    expect(q).toMatch(/WHERE recipient_uei = @uei/);
    expect(q).toMatch(/AND STARTS_WITH\(award_id, 'CONT_'\)/); // contracts only
    expect(q).not.toMatch(/obligation_amount\s*>\s*0/); // de-obligations are netted, never filtered out
    expect(q).not.toMatch(/COALESCE\([^)]*potential_award_value/); // a ceiling never stands in for obligated
    expect(q).toMatch(/potential_award_value .* AS ceiling/);
  });
});

describe('NET total across transactions, duplicated txn counted once (executed)', () => {
  it('runs the same dedupe + net aggregation on rows like the warehouse (PGlite stand-in for BigQuery)', async () => {
    // PGlite has no QUALIFY; DISTINCT ON (txn_id) is the same "each txn once" rule. The SUM/GROUP BY is identical.
    const db = new PGlite();
    await db.exec(`CREATE TABLE awards (txn_id text, award_id text, obligation_amount numeric);
      INSERT INTO awards VALUES
        ('t1','CONT_AWD_A',1000000),
        ('t2','CONT_AWD_A',250000),
        ('t3','CONT_AWD_A',-50000),      -- de-obligation: netted
        ('t3','CONT_AWD_A',-50000),      -- the same txn loaded twice: counted once
        ('t4','CONT_AWD_B',40000);`);
    const r = await db.query<{ award_id: string; obligated_net: string }>(`
      SELECT award_id, SUM(obligation_amount) AS obligated_net
      FROM (SELECT DISTINCT ON (txn_id) * FROM awards ORDER BY txn_id) d
      GROUP BY award_id ORDER BY award_id`);
    expect(r.rows.map((x) => [x.award_id, Number(x.obligated_net)])).toEqual([['CONT_AWD_A', 1_200_000], ['CONT_AWD_B', 40_000]]);
    await db.close();
  });
});

describe('mapFirmAwardRow / fetchFirmAwardHistory', () => {
  const row = (o: Partial<FirmAwardRow>): FirmAwardRow => ({
    award_id: 'CONT_AWD_X', piid: 'W91ZZZ20C0001', parent_piid: null, awarding_agency: 'Department of Defense', awarding_sub_agency: 'Department of the Army',
    description: 'IT support', naics_code: '541512', psc_code: 'DA01', obligated_net: '1200000', current_value: null, ceiling: '49000000',
    start_date: '2020-01-01', end_date: '2025-01-01', last_action: '2024-06-01', award_count: 3, ...o,
  });

  it('maps net obligated (string numerics too), keeps the ceiling separate, null stays null', () => {
    const a = mapFirmAwardRow(row({}))!;
    expect(a.obligated).toBe(1_200_000);
    expect(a.ceiling).toBe(49_000_000);
    expect(a.currentValue).toBeNull();
    expect(mapFirmAwardRow(row({ obligated_net: null }))!.obligated).toBeNull();
    expect(mapFirmAwardRow(row({ obligated_net: 0 }))!.obligated).toBe(0);
    expect(mapFirmAwardRow(row({ award_id: null }))).toBeNull();
    // An assistance award (grant / loan) never becomes contract past performance.
    expect(mapFirmAwardRow(row({ award_id: 'ASST_NON_ZZ0001_1200' }))).toBeNull();
    expect(mapFirmAwardRow(row({ award_id: 'CONT_IDV_ZZ_4700' }))).not.toBeNull();
  });

  it('known history with the warehouse total; a known empty history is known with 0 awards', async () => {
    const seen: Array<{ uei: string; limit: number }> = [];
    const r = await fetchFirmAwardHistory('zztest000001', async (_sql, p) => { seen.push(p); return [row({}), row({ award_id: 'CONT_AWD_Y' })]; });
    expect(seen[0]!.uei).toBe('ZZTEST000001');
    expect(r.history.state).toBe('known');
    expect(r.history.state === 'known' && r.history.awards.length).toBe(2);
    expect(r.totalAwards).toBe(3);
    const empty = await fetchFirmAwardHistory('ZZTEST000001', async () => []);
    expect(empty).toEqual({ history: { state: 'known', awards: [] }, totalAwards: 0 });
  });

  it('unknown is never zero: a query failure or a bad UEI is unknown, never an empty known history', async () => {
    const failed = await fetchFirmAwardHistory('ZZTEST000001', async () => { throw new Error('bq down'); });
    expect(failed).toEqual({ history: { state: 'unknown', reason: 'award_history_unavailable' }, totalAwards: null });
    expect((await fetchFirmAwardHistory('nope', async () => [])).history.state).toBe('unknown');
  });
});
