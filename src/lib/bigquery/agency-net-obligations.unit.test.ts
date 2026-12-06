/** D2 (ii): the agency-scoped Contractors query sums NET obligations (deobligations kept), not gross positive. */
import { describe, it, expect, vi } from 'vitest';

const captured: Array<{ query: string; cacheKey: string }> = [];
vi.mock('./cache', async (orig) => ({
  ...(await orig<typeof import('./cache')>()),
  queryCached: vi.fn(async (o: { query: string; cacheKey: string }) => { captured.push({ query: o.query, cacheKey: o.cacheKey }); return []; }),
  bqResultState: vi.fn(() => 'ok'),
}));

const { searchRecipients } = await import('./recipients');

describe('agency path SQL', () => {
  it('no obligation_amount > 0 row filter; positive-only counts; HAVING net > 0; cache key bumped', async () => {
    await searchRecipients({ agency: 'Department of Veterans Affairs', naics: '238220', state: 'GA', liveBq: true } as never);
    const q = captured.find((c) => c.cacheKey.startsWith('recipient-search-agency:'));
    expect(q).toBeTruthy();
    const where = q!.query.slice(q!.query.indexOf('WHERE'), q!.query.indexOf('GROUP BY'));
    expect(where).not.toMatch(/obligation_amount\s*>\s*0/);
    expect(q!.query).toMatch(/SUM\(IF\(STARTS_WITH\(award_id, 'CONT_AWD_'\), obligation_amount, 0\)\) AS total_obligated/);
    expect(q!.query).toMatch(/SUM\(IF\(STARTS_WITH\(award_id, 'CONT_IDV_'\), obligation_amount, 0\)\) AS idv_direct_obligated/);
    expect(q!.query).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q!.query).toMatch(/COUNT\(DISTINCT IF\(obligation_amount > 0, award_id, NULL\)\) AS award_count/);
    expect(q!.query).toMatch(/HAVING SUM\(IF\(STARTS_WITH\(award_id, 'CONT_AWD_'\), obligation_amount, 0\)\) > 0/);
    expect(q!.cacheKey).toMatch(/:v4/);
  });
});

describe('agency path fiscal-year window', () => {
  it('uses the FEDERAL fiscal year: in November 2026 the window is FY2025–FY2027, not 2024–2026', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
    try {
      const { queryCached } = await import('./cache');
      const calls = (queryCached as unknown as { mock: { calls: Array<[{ cacheKey: string; params: Record<string, unknown> }]> } }).mock.calls;
      calls.length = 0;
      await searchRecipients({ agency: 'Department of Transportation', naics: '541330', liveBq: true } as never);
      const call = calls.find(([o]) => o.cacheKey.startsWith('recipient-search-agency:'));
      expect(call![0].params).toMatchObject({ minYear: 2025, maxYear: 2027 });
    } finally { vi.useRealTimers(); }
  });
});

