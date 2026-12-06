/**
 * Coming back paging is offset-invariant (Reviewer B, #2284). An ordinary (not related-market, not
 * company-anchored) Coming back query used to size its SQL window as exactly limit + offset and then
 * re-rank it by evidence tier, so page 1 always said has_more:false and page 2's ranking differed from
 * page 1's. The mock honours .limit(n) like PostgREST so the window size is actually exercised.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { findOpportunities } from './find-opportunities';

type Row = Record<string, unknown>;

const limits: number[] = [];
function limitingClient(tables: Record<string, Row[]>) {
  const make = (table: string) => {
    let head = false;
    let lim: number | null = null;
    const rows = tables[table] || [];
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch']) {
      b[m] = (...args: unknown[]) => {
        if (m === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
        if (m === 'limit') { lim = Number(args[0]); if (table === 'recompete_opportunities') limits.push(lim); }
        return b;
      };
    }
    b.then = (resolve: (v: unknown) => unknown) =>
      resolve(head ? { data: null, count: rows.length, error: null } : { data: lim == null ? rows : rows.slice(0, lim), count: rows.length, error: null });
    return b;
  };
  return { from: (t: string) => make(t) } as never;
}

const FAR = '2099-01-01T00:00:00+00:00';
/** Rows in end-date order. `direct` rows describe drone maintenance (buy-side evidence); the others only carry it in the holder's name. A literal query (no industry preset) is the ordinary, non-related-market shape. */
const recompete = (n: number, direct: boolean): Row => ({
  contract_id: `CONT_AWD_70B02C23P${String(n).padStart(7, '0')}_7014_-NONE-_-NONE-`, piid: `70B02C23P${String(n).padStart(7, '0')}`,
  incumbent_name: direct ? `ACME ${n} LLC` : `DRONE MAINTENANCE ${n} LLC`, incumbent_uei: `UEI${n}`,
  awarding_agency: 'Department of Homeland Security', awarding_sub_agency: 'U.S. Customs and Border Protection',
  naics_code: direct ? '488190' : '541611', naics_description: null, psc_code: direct ? 'J015' : 'R408',
  psc_description: direct ? 'MAINT/REPAIR OF AIRCRAFT' : 'PROGRAM MANAGEMENT/SUPPORT SERVICES',
  description: direct ? 'DRONE MAINTENANCE SERVICES' : 'PROGRAM MANAGEMENT SUPPORT',
  potential_total_value: 1e6, total_obligation: 1e6, period_of_performance_current_end: `2027-03-${String(10 + n).padStart(2, '0')}`,
  place_of_performance_state: 'FL', place_of_performance_city: null, set_aside_type: null, recompete_likelihood: 'high', map_lat: 1,
  last_synced_at: FAR, contract_type: 'DEFINITIVE CONTRACT',
});

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-22T12:00:00Z')); }); // date-ok: fixed clock (expires 2027-12-31)
afterAll(() => { vi.useRealTimers(); });

// Soonest-ending first: five holder-name-only rows, then five buy-side rows. The tier sort moves buy-side rows ahead.
const backs = [0, 1, 2, 3, 4].map((n) => recompete(n, false)).concat([5, 6, 7, 8, 9].map((n) => recompete(n, true)));
const run = (offset: number) => findOpportunities({ query: 'drone maintenance', limit_per_horizon: 5, offset_per_horizon: offset } as never, {
  client: limitingClient({ sam_opportunities: [], recompete_opportunities: backs, agency_forecasts: [] }),
});
const ids = (h: { items: Array<{ identity: { id: string } }> }) => h.items.map((i) => i.identity.id);

describe('Coming back paging is offset-invariant for an ordinary query', () => {
  it('page 1 says has_more when more rows match', async () => {
    const p1 = await run(0);
    expect(p1.horizons.coming_back.items.length).toBeGreaterThan(0);
    expect(p1.horizons.coming_back.page).toMatchObject({ offset: 0, has_more: true, next_offset: p1.horizons.coming_back.items.length });
  });
  it('pages 1 and 2 are disjoint and together cover every matched row once', async () => {
    const p1 = await run(0);
    const p2 = await run(p1.horizons.coming_back.page!.next_offset!);
    const a = ids(p1.horizons.coming_back); const b = ids(p2.horizons.coming_back);
    expect(a.filter((x) => b.includes(x))).toEqual([]);
    const p3 = p2.horizons.coming_back.page?.next_offset != null ? ids((await run(p2.horizons.coming_back.page!.next_offset!)).horizons.coming_back) : [];
    const all = [...a, ...b, ...p3];
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(p1.horizons.coming_back.page!.window_size);
  });
  it('page 1 fetches exactly `limit` rows, as before paging existed (no default-output drift)', async () => {
    limits.length = 0;
    await run(0);
    expect(Math.max(...limits)).toBe(5);
  });
});
