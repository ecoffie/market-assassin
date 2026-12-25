import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchUSASpendingAwards, getExpiringContractsUSASpending } from './usaspending-fallback';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('usaspending-fallback — NAICS 3-/5-digit expansion', () => {
  it('searchUSASpendingAwards expands 3-digit and 5-digit NAICS and short-circuits on unresolvable prefix', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    await searchUSASpendingAwards({ naicsCode: '238' });
    expect(posted[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });

    posted.length = 0;
    const bad = await searchUSASpendingAwards({ naicsCode: '999' });
    expect(posted).toHaveLength(0);
    expect(bad.contracts).toEqual([]);
  });

  it('getExpiringContractsUSASpending expands 5-digit NAICS and returns [] with zero fetches on unresolvable prefix', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    await getExpiringContractsUSASpending('62422');
    expect(posted[0].naics_codes).toEqual({ require: ['624221', '624229'] });

    posted.length = 0;
    const empty = await getExpiringContractsUSASpending('999');
    expect(posted).toHaveLength(0);
    expect(empty).toEqual([]);
  });
});
