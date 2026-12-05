/**
 * §9 office-path award history (MRR audit, 2026-11-28). The old query returned
 * MAX(COALESCE(potential_award_value, current_award_value, total_obligated, 0)) as one "award amount", which §9
 * labelled "award lifetime total to date": a CEILING printed as obligated; a missing amount became 0; rows were
 * grouped by PIID (not unique).
 */
import { describe, it, expect, vi } from 'vitest';

const queries: string[] = [];
let rows: Array<Record<string, unknown>> = [];
vi.mock('@/lib/bigquery/client', () => ({
  BQ_TABLES: { awards: '`p.d.awards`' },
  bqJobOptions: () => ({}),
  bqQuery: vi.fn(async (o: { query: string }) => { queries.push(o.query); return rows; }),
}));

const { queryAwardsByAwardingOffice } = await import('./office-awards');

describe('queryAwardsByAwardingOffice', () => {
  it('one row per award_id, each txn once, obligated / current / ceiling returned separately', async () => {
    rows = [];
    await queryAwardsByAwardingOffice({ officeCode: 'W900KK', naics: '541330' } as never);
    const q = queries.at(-1)!;
    expect(q).toMatch(/GROUP BY award_id/);
    expect(q).not.toMatch(/GROUP BY piid/);
    expect(q).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q).toMatch(/SUM\(obligation_amount\) AS obligated_net/);
    expect(q).toMatch(/AS current_value/);
    expect(q).toMatch(/AS ceiling/);
    expect(q).not.toMatch(/COALESCE\(potential_award_value, current_award_value, total_obligated, 0\)/);
  });

  it('a missing amount stays null (never 0); a reported zero stays 0', async () => {
    rows = [
      { award_id: 'CONT_AWD_A', piid: 'W900KK24C0001', obligated_net: null, current_value: null, ceiling: null },
      { award_id: 'CONT_AWD_B', piid: 'W900KK24C0002', obligated_net: 0, current_value: '1000', ceiling: '5000' },
    ];
    const r = await queryAwardsByAwardingOffice({ officeCode: 'W900KK' } as never);
    expect(r.rows[0]).toMatchObject({ obligatedNet: null, currentValue: null, ceiling: null });
    expect(r.rows[1]).toMatchObject({ obligatedNet: 0, currentValue: 1000, ceiling: 5000 });
  });

  it('MRR-02: total_matching (a window count before LIMIT) is returned; no rows → null, never 0 or rows.length', async () => {
    rows = [
      { award_id: 'CONT_AWD_A', piid: 'W900KK24C0001', total_matching: '640' },
      { award_id: 'CONT_AWD_B', piid: 'W900KK24C0002', total_matching: '640' },
    ];
    const r = await queryAwardsByAwardingOffice({ officeCode: 'W900KK' } as never);
    expect(queries.at(-1)!).toMatch(/COUNT\(\*\) OVER \(\) AS total_matching/);
    expect(r.totalMatching).toBe(640);
    rows = [];
    expect((await queryAwardsByAwardingOffice({ officeCode: 'W900KK' } as never)).totalMatching).toBeNull();
  });
});
