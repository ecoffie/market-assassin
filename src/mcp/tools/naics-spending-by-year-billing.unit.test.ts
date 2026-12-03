/**
 * #2398 review fixes.
 * - Agent 4 (REQUIRED): invalid input must never be charged. classifyBillingOutcome reads only
 *   `_meta.validation_error`; the tool used to set it on the result's top level only, so a bad NAICS, state or
 *   fiscal-year range fell through to `billable_no_result` and cost 5 credits.
 * - Agent 4 (recommended): when both small-business series fail, the answer has no small-business data and is not billed.
 * - Max (NEEDS WORK): a returned row with a null amount is UNKNOWN for that year, never $0.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// The tool's 12h cache is a database: pass straight through, recording each key.
const cacheKeys: unknown[] = [];
vi.mock('@/lib/mcp/external-cache', () => ({
  withCache: async (_api: string, key: unknown, _ttl: number, fetcher: () => Promise<unknown>) => {
    cacheKeys.push(key);
    return { value: await fetcher(), fromCache: false };
  },
}));

import { naicsSpendingByYear, naicsSpendingCacheKey } from './naics-spending-by-year';
import { classifyBillingOutcome } from '@/lib/mcp/credit-integrity';
import { getNaicsSpendingByYear } from '@/lib/usaspending/naics-spending-by-year';

const NOW = new Date('2026-11-22T00:00:00Z');

function stubFetch(byKind: Record<'total' | 'sb' | 'aside', Array<[number, number | null]> | 'fail'>) {
  const calls: unknown[] = [];
  const f = vi.fn(async (_url: string, init: { body: string }) => {
    const filters = JSON.parse(init.body).filters;
    calls.push(filters);
    const kind = filters.recipient_type_names ? 'sb' : filters.set_aside_type_codes ? 'aside' : 'total';
    const spec = byKind[kind as 'total' | 'sb' | 'aside'];
    if (spec === 'fail') return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ results: spec.map(([fy, amt]) => ({ aggregated_amount: amt, time_period: { fiscal_year: String(fy) } })) }) };
  });
  return { f, calls };
}

describe('invalid input is never charged (Agent 4, REQUIRED)', () => {
  beforeEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ['a bad NAICS', { naics: 'abc' }],
    ['a bad state', { naics: '541512', state: 'Atlantis' }],
    ['a fiscal-year range that is too wide', { naics: '541512', from_fy: 2009, to_fy: 2026 }],
  ])('%s → nonbillable_invalid_input, with validation_error in _meta', async (_label, input) => {
    const { f } = stubFetch({ total: [], sb: [], aside: [] });
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear(input as never);
    expect(r._meta.validation_error).toBeTruthy();
    expect(r.validation_error).toBe(r._meta.validation_error);
    expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
    expect(f).not.toHaveBeenCalled(); // nothing was fetched for invalid input
  });
});

describe('a partial answer is not billed (Reviewer A item 2)', () => {
  it.each([
    ['only the small-business series failed', { sb: 'fail' as const, aside: [[2026, 200]] as Array<[number, number]> }, ['small_business']],
    ['only the set-aside series failed', { sb: [[2026, 500]] as Array<[number, number]>, aside: 'fail' as const }, ['set_aside']],
  ])('%s → nonbillable_system_failure', async (_label, spec, failed) => {
    const { f } = stubFetch({ total: [[2025, 1000], [2026, 2000]], ...spec });
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2025, to_fy: 2026 } as never);
    expect(r._meta.grounded).toBe(true); // the total came back…
    expect(r._meta.failed_series).toEqual(failed);
    expect(classifyBillingOutcome(r)).toBe('nonbillable_system_failure'); // …but a column is null, so no charge
    vi.unstubAllGlobals();
  });

  it('every series answered → billed', async () => {
    const { f } = stubFetch({ total: [[2025, 1000], [2026, 2000]], sb: [[2026, 500]], aside: [[2026, 200]] });
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2025, to_fy: 2026 } as never);
    expect(r._meta.billing_outcome).toBeUndefined();
    expect(classifyBillingOutcome(r)).toBe('billable_success');
    vi.unstubAllGlobals();
  });
});

describe('a fiscal year in progress is marked partial (Reviewer A item 1)', () => {
  it('to_fy = latest complete + 1 → that row is partial_year, and basis and totals say so', async () => {
    const { f } = stubFetch({ total: [[2026, 2000], [2027, 300]], sb: [[2026, 500], [2027, 100]], aside: [[2026, 200], [2027, 50]] });
    const lib = await getNaicsSpendingByYear({ naics: '541512', from_fy: 2026, to_fy: 2027 }, f as unknown as typeof fetch, NOW);
    expect(lib.latest_complete_fy).toBe(2026);
    expect(lib.years.map((y) => [y.fiscal_year, y.partial_year])).toEqual([[2026, false], [2027, true]]);
    expect(lib.totals.includes_partial_year).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2026, to_fy: 2027 } as never);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(r.years[1]).toMatchObject({ fiscal_year: 2027, partial_year: true });
    expect(r.basis.measure).toMatch(/FY2027 is still in progress/);
    expect(r.totals.includes_partial_year).toBe(true);
    expect(r.totals.note).toMatch(/FY2027.*year-to-date/);
  });

  it('a range of complete years has no partial row and no note', async () => {
    const { f } = stubFetch({ total: [[2025, 1000], [2026, 2000]], sb: [], aside: [] });
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2025, to_fy: 2026 } as never);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(r.years.every((y) => y.partial_year === false)).toBe(true);
    expect(r.totals.note).toBeNull();
    expect(r.basis.measure).not.toMatch(/in progress/);
  });
});

describe('basis makes no unverified claim (Reviewer A item 3)', () => {
  it('sb_set_aside does not claim set-aside <= small_business_won', async () => {
    const { f } = stubFetch({ total: [[2026, 2000]], sb: [[2026, 500]], aside: [[2026, 200]] });
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2026, to_fy: 2026 } as never);
    vi.unstubAllGlobals();
    expect(r.basis.sb_set_aside).not.toMatch(/<=|always/i);
  });
});

describe('the cache key is normalized (Reviewer A item 4)', () => {
  it('order, spacing, array vs string, duplicates and state spelling all give one key', async () => {
    const keys = [
      naicsSpendingCacheKey({ naics: '541511, 541330', state: 'Florida' }),
      naicsSpendingCacheKey({ naics: '541330,541511', state: 'fl' }),
      naicsSpendingCacheKey({ naics: ['541330', '541511', '541330'], state: 'FL' }),
    ];
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
    expect(keys[0]).toMatchObject({ naics: '541330,541511', state: 'FL' });
  });

  it('different questions keep different keys', () => {
    const a = naicsSpendingCacheKey({ naics: '541511' });
    expect(naicsSpendingCacheKey({ naics: '541512' })).not.toEqual(a);
    expect(naicsSpendingCacheKey({ naics: '541511', state: 'VA' })).not.toEqual(a);
    expect(naicsSpendingCacheKey({ naics: '541511', to_fy: 2025 })).not.toEqual(a);
    expect(naicsSpendingCacheKey({ naics: '541511 abc' })).not.toEqual(a); // an invalid token is never dropped from the key
  });

  it('the tool passes the normalized key to the cache', async () => {
    const { f } = stubFetch({ total: [[2026, 2000]], sb: [[2026, 500]], aside: [[2026, 200]] });
    vi.stubGlobal('fetch', f);
    cacheKeys.length = 0;
    await naicsSpendingByYear({ naics: '541511, 541330', from_fy: 2026, to_fy: 2026 } as never);
    vi.unstubAllGlobals();
    expect(cacheKeys[0]).toEqual(naicsSpendingCacheKey({ naics: ['541330', '541511'], from_fy: 2026, to_fy: 2026 }));
  });
});

describe('both small-business series failed → not billed (Agent 4, recommended)', () => {
  it('sets billing_outcome nonbillable_system_failure', async () => {
    const { f } = stubFetch({ total: [[2025, 1000], [2026, 2000]], sb: 'fail', aside: 'fail' });
    vi.stubGlobal('fetch', f);
    const r = await naicsSpendingByYear({ naics: '541512', from_fy: 2025, to_fy: 2026 } as never);
    expect(r._meta.billing_outcome).toBe('nonbillable_system_failure');
    expect(classifyBillingOutcome(r)).toBe('nonbillable_system_failure');
    vi.unstubAllGlobals();
  });
});

describe('a returned row with a null amount is unknown, never $0 (Max, NEEDS WORK)', () => {
  it('the year is null and the totals are null; an absent year stays a real $0', async () => {
    const { f } = stubFetch({ total: [[2025, null], [2026, 2000]], sb: [[2025, 100], [2026, 500]], aside: [[2026, 200]] });
    const r = await getNaicsSpendingByYear({ naics: '541512', from_fy: 2025, to_fy: 2026 }, f as unknown as typeof fetch, NOW);
    expect(r.years[0].total_obligated).toBeNull();
    expect(r.years[0].small_business_won_pct).toBeNull(); // no denominator → no share
    expect(r.totals.total_obligated).toBeNull(); // one unknown year makes the sum unknown
    expect(r.years[0].sb_set_aside_obligated).toBe(0); // set-aside series succeeded with no 2025 row: a real $0
    expect(r.years[1].total_obligated).toBe(2000);
  });
});
