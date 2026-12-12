/**
 * Regression: 2026-12-05 prod, NAICS 484230. USAspending reset three of the four
 * spending_by_category sockets (UND_ERR_SOCKET "other side closed"); the route
 * answered 200 with empty Departments + Contracting Agencies, Vendors populated, and
 * the panel said "No data for this NAICS + filter". It also cached that result.
 *
 * Only global fetch (USAspending) and Supabase are stubbed; the real
 * fetchSpendingCategory / fetchLeaderboardCategories run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const upsert = vi.fn(async () => ({ error: null }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => {
        const chain = {
          eq: () => chain,
          maybeSingle: async () => ({ data: null, error: null }), // cache miss
        };
        return chain;
      },
      upsert,
    }),
  }),
}));

vi.mock('@/lib/market/spend-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/market/spend-query')>();
  return {
    ...actual,
    resolveMarketScope: vi.fn(async () => ({
      marketFilter: null,
      naicsCodes: ['484230'],
      rankedByDominantNaics: false,
    })),
  };
});

import { GET } from './route';

const okBody = (prefix: string) => ({
  results: [
    { name: `${prefix} A`, amount: 300 },
    { name: `${prefix} B`, amount: 200 },
  ],
});

/** Per-category behaviour: 'ok' | 'reset' (every attempt) | 'reset-once'. */
function stubUsaspending(plan: Record<string, 'ok' | 'reset' | 'reset-once'>) {
  const attempts: Record<string, number> = {};
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const { category } = JSON.parse(String(init?.body || '{}'));
    attempts[category] = (attempts[category] || 0) + 1;
    const mode = plan[category] || 'ok';
    if (mode === 'reset' || (mode === 'reset-once' && attempts[category] === 1)) {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
    }
    return new Response(JSON.stringify(okBody(category)), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return attempts;
}

const call = async () => {
  const res = await GET(new NextRequest('https://getmindy.ai/api/usaspending/fpds-top-n?naics=484230'));
  return { status: res.status, json: await res.json() };
};

describe('fpds-top-n — a failed category is unknown, never "no data"', () => {
  beforeEach(() => {
    upsert.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports the categories USAspending did not answer and does not cache them', async () => {
    stubUsaspending({ awarding_agency: 'reset', awarding_subagency: 'reset', funding_agency: 'reset', recipient: 'ok' });
    const { status, json } = await call();
    expect(status).toBe(200);
    expect(json.top_vendors).toHaveLength(2);
    expect(json.top_departments).toEqual([]);
    expect(json.failed_categories.sort()).toEqual(['awarding_agency', 'awarding_subagency', 'funding_agency']);
    // The departments sum is unknown when departments failed — not $0.
    expect(json.total_obligation).toBeNull();
    // Never serve an outage from cache for 24h.
    expect(upsert).not.toHaveBeenCalled();
  });

  it('retries a transient socket reset once and recovers the list', async () => {
    const attempts = stubUsaspending({ awarding_agency: 'reset-once', awarding_subagency: 'reset-once' });
    const { json } = await call();
    expect(attempts.awarding_agency).toBe(2);
    expect(json.failed_categories).toEqual([]);
    expect(json.top_departments).toHaveLength(2);
    expect(json.top_contracting).toHaveLength(2);
    expect(json.total_obligation).toBe(500);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('a genuinely empty upstream answer stays an empty list, not a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })));
    const { json } = await call();
    expect(json.failed_categories).toEqual([]);
    expect(json.top_departments).toEqual([]);
  });

  it('unusable/unparsed category rows land in failed_categories with null total_obligation and are never cached', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const { category } = JSON.parse(String(init?.body || '{}'));
      if (category === 'awarding_agency') {
        return new Response(JSON.stringify({ results: [{ name: '', amount: 0 }] }), { status: 200 });
      }
      return new Response(JSON.stringify(okBody(category)), { status: 200 });
    }));
    const { json } = await call();
    expect(json.failed_categories).toEqual(['awarding_agency']);
    expect(json.top_departments).toEqual([]);
    expect(json.total_obligation).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });
});
