import { beforeEach, describe, expect, it, vi } from 'vitest';

const bq = vi.hoisted(() => ({ rows: new Map<string, number | null>(), queries: [] as string[], results: [] as unknown[][] }));
vi.mock('@/lib/bigquery/client', () => ({
  BQ_TABLES: { districtAnnual: '`p.d.district_annual`', districtTop: '`p.d.district_top`' },
  bqJobOptions: () => ({ labels: {}, maximumBytesBilled: '1' }),
  bqTableRows: async (t: string) => bq.rows.get(t) ?? null,
  bqQuery: async (o: { query: string }) => { bq.queries.push(o.query); return bq.results.shift() ?? []; },
}));

import { composeSide, coverageWarnings, stateTxnYears, getDistrictContractingProfile, latestCompleteFiscalYear, resolveYears, type AnnualRow, type TopRow } from './profile';
import { NOT_LOADED, NOT_REPORTED } from './rollup-sql';
import { parseCongressionalDistrict } from '@/lib/usaspending/congressional-district';

function row(side: 'pop' | 'recipient', district: string, fy: number, obligations: number, extra: Record<string, number> = {}): AnnualRow {
  return { side, district, fiscal_year: fy, obligations, txn_count: obligations > 0 ? 10 : 0, award_count: obligations > 0 ? 4 : 0, ...extra } as AnnualRow;
}

const state: AnnualRow[] = [
  row('pop', '02', 2024, 100, { small_business_obl: 40, small_business_known_obl: 80, black_american_owned_obl: 5, black_american_owned_known_obl: 50 }),
  row('pop', '02', 2025, 300, { small_business_obl: 60, small_business_known_obl: 300 }),
  row('pop', '01', 2024, 500),
  row('pop', '01', 2025, 500),
  row('pop', NOT_REPORTED, 2025, 50),
  row('pop', NOT_LOADED, 2024, 2000),
  row('recipient', '02', 2025, 7),
];
const top: TopRow[] = [
  { side: 'pop', dim: 'agency', key: 'DEPARTMENT OF DEFENSE', label: 'DEPARTMENT OF DEFENSE', obligations: 250, award_count_sum: 3, years_in_top: 2 },
  { side: 'pop', dim: 'agency', key: 'DEPARTMENT OF AGRICULTURE', label: 'DEPARTMENT OF AGRICULTURE', obligations: 150, award_count_sum: 2, years_in_top: 2 },
  { side: 'recipient', dim: 'agency', key: 'GSA', label: 'GSA', obligations: 7, award_count_sum: 1, years_in_top: 1 },
];

describe('composeSide', () => {
  const pop = composeSide({ side: 'pop', district: '02', fromFy: 2024, toFy: 2025, stateAnnual: state, top, topN: 10 });

  it('sums only this district on this side', () => {
    expect(pop.total_obligations).toBe(400);
    expect(pop.annual).toEqual([
      { fiscal_year: 2024, obligations: 100, award_count: 4, txn_count: 10 },
      { fiscal_year: 2025, obligations: 300, award_count: 4, txn_count: 10 },
    ]);
  });

  it('a share is of the known money, with coverage beside it', () => {
    expect(pop.participation.small_business).toMatchObject({ obligations: 100, known_obligations: 380, share_of_known: 0.2632, coverage: 0.95 });
    expect(pop.participation.black_american_owned).toMatchObject({ obligations: 5, known_obligations: 50, share_of_known: 0.1, coverage: 0.125 });
  });

  it('nothing known is a null share, never 0%', () => {
    expect(pop.participation.c8a).toMatchObject({ obligations: 0, known_obligations: 0, share_of_known: null, coverage: 0 });
  });

  it('ranks among real districts only, sentinels excluded', () => {
    expect(pop.rank_in_state).toEqual({ rank: 2, of: 2 });
  });

  it('reports unassigned and not-yet-loaded money per year', () => {
    expect(pop.coverage).toEqual([
      { fiscal_year: 2024, state_total: 2600, assigned_to_a_district: 600, district_not_reported: 0, not_yet_loaded: 2000, assigned_share: 0.2308 },
      { fiscal_year: 2025, state_total: 850, assigned_to_a_district: 800, district_not_reported: 50, not_yet_loaded: 0, assigned_share: 0.9412 },
    ]);
    expect(coverageWarnings([pop], { stateTxns: stateTxnYears(state) }).join('\n')).toMatch(/not loaded yet for part of the state in FY2024/);
  });

  it('keeps the two sides apart', () => {
    const rec = composeSide({ side: 'recipient', district: '02', fromFy: 2024, toFy: 2025, stateAnnual: state, top, topN: 10 });
    expect(rec.total_obligations).toBe(7);
    expect(rec.top_agencies.map((a) => a.key)).toEqual(['GSA']);
    expect(pop.top_agencies.map((a) => a.key)).toEqual(['DEPARTMENT OF DEFENSE', 'DEPARTMENT OF AGRICULTURE']);
    expect(pop.top_agencies[0].share_of_district).toBe(0.625);
  });

  it('a year with nothing for the whole state is called not loaded, not zero', () => {
    const side = composeSide({ side: 'pop', district: '02', fromFy: 2023, toFy: 2024, stateAnnual: state, top: [], topN: 10 });
    const text = coverageWarnings([side], { stateTxns: stateTxnYears(state) }).join('\n');
    expect(text).toMatch(/no contract actions for the whole state in FY2023; treat those years as not loaded/);
    expect(text).not.toMatch(/recorded for this district in FY2023/);
  });

  it('net $0 for a state with transactions is a value, not "not loaded"', () => {
    const netZero = [row('pop', '02', 2024, 0, {}), { ...row('pop', '02', 2024, 0), txn_count: 3 } as AnnualRow];
    const side = composeSide({ side: 'pop', district: '02', fromFy: 2024, toFy: 2024, stateAnnual: netZero, top: [], topN: 10 });
    expect(coverageWarnings([side], { stateTxns: stateTxnYears(netZero) }).join('\n')).not.toMatch(/not loaded/);
  });

  it('a district with no actions in a year is said, not hidden', () => {
    const empty = composeSide({ side: 'pop', district: '09', fromFy: 2024, toFy: 2025, stateAnnual: state, top: [], topN: 10 });
    expect(empty.total_obligations).toBe(0);
    expect(empty.rank_in_state).toBeNull();
    expect(coverageWarnings([empty], { stateTxns: stateTxnYears(state) }).join('\n')).toMatch(/no contract actions recorded for this district in FY2024, FY2025/);
  });
});

describe('years', () => {
  it('FY2025 is the latest complete year on 2026-02-01 and on 2025-10-01 (FY2026 has just begun)', () => {
    expect(latestCompleteFiscalYear(new Date('2026-02-01T00:00:00Z'))).toBe(2025);
    expect(latestCompleteFiscalYear(new Date('2025-10-01T00:00:00Z'))).toBe(2025);
    expect(latestCompleteFiscalYear(new Date('2025-09-30T00:00:00Z'))).toBe(2024);
  });
  it('defaults to FY2021..FY2025 and refuses a bad range', () => {
    expect(resolveYears(undefined, undefined, 2026)).toEqual({ from: 2021, to: 2025 });
    expect(resolveYears(2024, 2021, 2026)).toBeNull();
    expect(resolveYears(2010, 2012, 2026)).toBeNull();
  });
});

/** A fixed, injected clock: the profile is pure given `now`. */
const FIXED_NOW = new Date('2026-06-01T00:00:00Z');

describe('getDistrictContractingProfile', () => {
  const ms02 = parseCongressionalDistrict('MS-02');
  if (!ms02.ok) throw new Error('parse');
  beforeEach(() => { bq.rows.clear(); bq.queries.length = 0; bq.results.length = 0; });

  it('is unavailable, with no numbers, until the rollups exist', async () => {
    const p = await getDistrictContractingProfile({ district: ms02.value }, FIXED_NOW);
    expect(p.status).toBe('unavailable');
    expect(p.place_of_performance).toBeUndefined();
    expect(bq.queries).toEqual([]);
  });

  it('reads only the rollups, filtered to the state and basis', async () => {
    bq.rows.set('district_annual', 10).set('district_top', 10);
    bq.results.push([row('pop', '02', 2025, 10)], []);
    const p = await getDistrictContractingProfile({ district: ms02.value, basis: 'original', fromFy: 2025, toFy: 2025 }, FIXED_NOW);
    expect(p.status).toBe('grounded');
    expect(p.basis).toBe('original');
    expect(p.place_of_performance?.total_obligations).toBe(10);
    expect(bq.queries.join('\n')).not.toMatch(/\bawards\b/);
    expect(bq.queries[0]).toMatch(/WHERE state = @state AND basis = @basis/);
  });
});
