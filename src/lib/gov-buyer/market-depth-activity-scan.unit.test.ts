import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Production 2026-12-13: the activity lookup for a 541611 pool failed with "Query exceeded limit for bytes billed:
 * 1073741824. 1080033280 or higher required". The award check was a correlated EXISTS keyed on r.recipient_uei, so
 * BigQuery could not prune the awards table's recipient_uei clustering and read the recipient_uei + naics_code
 * columns of every award row. The fix filters the awards scan by the same UEI list (a constant predicate that prunes
 * clustered blocks) without changing what "won_target_naics" means.
 */
const queryCached = vi.fn();
const bqDegraded = vi.fn(() => false);
vi.mock('@/lib/bigquery/cache', () => ({
  queryCached: (...a: unknown[]) => queryCached(...a),
  bqDegraded: (...a: unknown[]) => bqDegraded(...(a as [])),
  bqDegradedReason: () => null,
}));
vi.mock('@vercel/kv', () => ({ kv: { get: vi.fn(), set: vi.fn() } }));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));

import { fetchActivity } from './market-research';
import { ACTIVITY_MAX_BYTES, REAL_541512_ACTIVITY_UEIS } from './evaluation-bound';

const UEIS = [...REAL_541512_ACTIVITY_UEIS].slice(0, 3);

describe('market-depth activity lookup stays inside the 1 GiB cap', () => {
  beforeEach(() => {
    queryCached.mockReset();
    bqDegraded.mockReset();
    bqDegraded.mockReturnValue(false);
  });

  it('filters the awards scan by the UEI list (cluster pruning) and reads only the two columns it needs', async () => {
    queryCached.mockResolvedValue([]);
    await fetchActivity(UEIS, '541611', UEIS.length);
    const opts = queryCached.mock.calls[0]![0] as { query: string; params: Record<string, unknown>; maximumBytesBilled?: unknown };
    const sql = opts.query.replace(/\s+/g, ' ');
    // Awards must be filtered by the constant UEI list, not only by a correlated r.recipient_uei equality.
    expect(sql).toMatch(/FROM \S*awards\S* a WHERE a\.recipient_uei IN UNNEST\(@ueis\) AND a\.naics_code = @naics/);
    expect(sql).not.toMatch(/EXISTS/);
    expect(sql).not.toMatch(/SELECT \*|a\.\*/);
    // The award subquery reads recipient_uei and naics_code only.
    const awardSub = sql.match(/SELECT DISTINCT (.*?) FROM \S*awards/);
    expect(awardSub?.[1]).toBe('a.recipient_uei');
    expect(opts.params).toEqual({ ueis: UEIS, naics: '541611' });
    // The cap is unchanged.
    expect(ACTIVITY_MAX_BYTES).toBe(1024 * 1024 * 1024);
    expect(JSON.stringify(opts)).toContain(String(ACTIVITY_MAX_BYTES));
  });

  it('keeps the result shape: numbers, last action date, won_target_naics', async () => {
    queryCached.mockResolvedValue([
      { recipient_uei: UEIS[0], total_obligated: 1250000.5, award_count: 7, distinct_agency_count: 2, last_action_date: '2031-03-04', won_target_naics: true },
      { recipient_uei: UEIS[1], total_obligated: 0, award_count: 0, distinct_agency_count: 0, last_action_date: null, won_target_naics: false },
    ]);
    const { map, degraded } = await fetchActivity(UEIS, '541611', UEIS.length);
    expect(degraded).toBe(false);
    expect(map.get(UEIS[0]!)).toEqual({ totalObligated: 1250000.5, awardCount: 7, distinctAgencyCount: 2, lastActionDate: '2031-03-04', wonTargetNaics: true });
    expect(map.get(UEIS[1]!)).toEqual({ totalObligated: 0, awardCount: 0, distinctAgencyCount: 0, lastActionDate: null, wonTargetNaics: false });
    expect(map.has(UEIS[2]!)).toBe(false);
  });

  it('a degraded lookup is reported as degraded, never as measured zeros', async () => {
    queryCached.mockResolvedValue([]);
    bqDegraded.mockReturnValue(true);
    const { map, degraded } = await fetchActivity(UEIS, '541611', UEIS.length);
    expect(degraded).toBe(true);
    expect(map.size).toBe(0);
  });
});
