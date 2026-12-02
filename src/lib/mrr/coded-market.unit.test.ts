/** MRR-05: the coded-market aggregate. One query; failure is unknown; an empty aggregate is a measured zero. */
import { describe, it, expect, vi } from 'vitest';

const seen: Array<{ query: string; params: Record<string, unknown> }> = [];
let rows: Array<Record<string, unknown>> = [];
let agencyKnown = false;
let fail = false;
vi.mock('@/lib/bigquery/client', () => ({
  BQ_TABLES: { awards: '`p.d.awards`' },
  bqJobOptions: () => ({}),
  bqQuery: vi.fn(async (o: { query: string; params: Record<string, unknown> }) => {
    seen.push(o);
    if (fail) throw new Error('quota');
    if (/agency name resolution/.test(o.query)) return agencyKnown ? [{ known: 1 }] : [];
    return rows;
  }),
}));

const { queryCodedMarket } = await import('./coded-market');
const Q = { naics: '541330', psc: 'r425', fyFrom: 2023, fyTo: 2025 };

describe('queryCodedMarket', () => {
  it('filters NAICS + PSC + fiscal years, one transaction each, and returns totals and the top recipients', async () => {
    fail = false;
    rows = [{ obligated: '1000', award_count: '12', recipients: '3', top: [{ uei: 'A', name: 'A Co', obligated: '700' }, { uei: 'B', name: null, obligated: 0 }] }];
    const r = await queryCodedMarket({ ...Q, agency: 'Department of the Navy' });
    const q = seen.at(-1)!;
    expect(q.query).toMatch(/fiscal_year BETWEEN @fyFrom AND @fyTo/);
    expect(q.query).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q.query).toMatch(/naics_code IN UNNEST\(@naicsCodes\)/);
    expect(q.params).toMatchObject({ naicsCodes: ['541330'], psc: 'R425', office: '', agency: 'Department of the Navy', fyFrom: 2023, fyTo: 2025 });
    expect(r).toMatchObject({ ok: true, obligated: 1000, awardCount: 12, recipients: 3 });
    expect(r.top).toEqual([{ uei: 'A', name: 'A Co', obligated: 700 }]); // a zero-obligation row is not a top recipient
  });

  it('an office scope replaces the agency scope', async () => {
    rows = [{ obligated: 1, award_count: 1, recipients: 1, top: [] }];
    await queryCodedMarket({ ...Q, officeCode: 'n00421', agency: 'Department of the Navy' });
    expect(seen.at(-1)!.params).toMatchObject({ office: 'N00421', agency: '' });
  });

  it('NAICS 333318 is queried with its 2022 successor 333310 and not the sibling codes', async () => {
    rows = [{ obligated: 1, award_count: 1, recipients: 1, top: [] }];
    await queryCodedMarket({ ...Q, naics: '333318' });
    const codes = (seen.at(-1)!.params.naicsCodes as string[]).slice().sort();
    expect(codes).toEqual(['333310', '333318']);
    expect(codes).not.toContain('333314');
  });

  it('a free-text agency that matches no awarding agency is unresolved, never a measured zero', async () => {
    agencyKnown = false;
    rows = [{ obligated: null, award_count: null, recipients: 0, top: null }];
    const r = await queryCodedMarket({ ...Q, agency: 'Not A Real Agency' });
    expect(r.ok).toBe(false);
    expect(r.agencyUnresolved).toBe(true);
    expect(r.obligated).toBeNull();
    expect(r.recipients).toBeNull();
    const resolution = seen.filter((s) => /agency name resolution/.test(s.query));
    expect(resolution.at(-1)?.params).toMatchObject({ agency: 'Not A Real Agency' });
  });

  it('a known agency with no matching awards is still a measured zero', async () => {
    agencyKnown = true;
    rows = [{ obligated: null, award_count: null, recipients: 0, top: null }];
    const r = await queryCodedMarket({ ...Q, agency: 'Department of the Navy' });
    expect(r).toMatchObject({ ok: true, obligated: 0, recipients: 0 });
    expect(r.agencyUnresolved).toBeUndefined();
    agencyKnown = false;
  });

  it('an aggregate over no rows is a measured zero; a failed query is unknown (null), never 0', async () => {
    rows = [{ obligated: null, award_count: null, recipients: 0, top: null }];
    expect(await queryCodedMarket(Q)).toMatchObject({ ok: true, obligated: 0, recipients: 0 });
    rows = [];
    expect(await queryCodedMarket(Q)).toMatchObject({ ok: false, obligated: null, recipients: null }); // no row = unknown
    fail = true;
    expect(await queryCodedMarket(Q)).toMatchObject({ ok: false, obligated: null, recipients: null });
    fail = false;
  });
});
