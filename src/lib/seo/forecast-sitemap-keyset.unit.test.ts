/** Forecast sitemap: keyset paging (2026-12-14).
 *  Same fix as the opportunities sitemap (PR #3460): the agency_forecasts drain pages by id,
 *  never by OFFSET, so each page costs about what page 0 costs. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  rowsPages: [] as Array<{ data: unknown[] | null; error: { message: string } | null }>,
  descPages: [] as Array<{ data: unknown[] | null; error: { message: string } | null }>,
  orders: [] as string[],
  ranges: [] as number[],
  gtCalls: [] as string[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      // Each from() call creates a fresh q; .like() (used only by the described drain) tags it
      // so .limit() routes to the correct page queue.
      const state = { isDescribed: false };
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.not = () => q;
      q.like = () => { state.isDescribed = true; return q; };
      q.gt = (_c: string, v: string) => { m.gtCalls.push(v); return q; };
      q.order = (c: string) => { m.orders.push(c); return q; };
      q.range = (from: number) => { m.ranges.push(from); return Promise.resolve((state.isDescribed ? m.descPages : m.rowsPages).shift() ?? { data: [], error: null }); };
      q.limit = () => Promise.resolve((state.isDescribed ? m.descPages : m.rowsPages).shift() ?? { data: [], error: null });
      return q;
    },
  }),
}));

import { getForecastSitemapEntries } from './forecast-pages';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  m.rowsPages = []; m.descPages = []; m.orders = []; m.ranges = []; m.gtCalls = [];
});

describe('getForecastSitemapEntries — keyset paging', () => {
  // Production 2026-12-14: /sitemap-forecasts.xml took 13–14 s cold (24,444 URLs) because OFFSET
  // pages re-walked every earlier row in agency_forecasts. Keyset paging (id > last) makes each
  // page cost about what page 0 costs (same fix as the opportunities sitemap, PR #3460).
  it('pages by id keyset, never by offset', async () => {
    const mkRow = (i: number) => ({
      id: `fid-${String(i).padStart(5, '0')}`,
      source_agency: 'DOD',
      title: null as string | null, // fails the thin gate — the test is about pagination, not output
      naics_code: null, estimated_value_min: null, estimated_value_max: null,
      estimated_value_range: null, anticipated_award_date: null, solicitation_date: null,
      fiscal_year: null, anticipated_quarter: null, status: null,
    });
    m.rowsPages = [
      { data: Array.from({ length: 1000 }, (_, i) => mkRow(i)), error: null },
      { data: Array.from({ length: 1000 }, (_, i) => mkRow(1000 + i)), error: null },
      { data: Array.from({ length: 500 }, (_, i) => mkRow(2000 + i)), error: null },
    ];
    m.descPages = [
      { data: Array.from({ length: 1000 }, (_, i) => ({ id: `fid-${String(i).padStart(5, '0')}` })), error: null },
      { data: [], error: null },
    ];

    await getForecastSitemapEntries();
    // No .range() calls — keyset, not offset
    expect(m.ranges).toEqual([]);
    // .gt('id', cursor) called for pages after the first: rows drain 2 + described drain 1 = 3
    expect(m.gtCalls).toHaveLength(3);
    // All orders are 'id'
    expect(m.orders.every((o) => o === 'id')).toBe(true);
  });

  it('throws on a read error instead of returning a partial set', async () => {
    m.rowsPages = [
      { data: Array.from({ length: 1000 }, (_, i) => ({ id: `fid-${i}`, title: null, source_agency: 'DOD' })), error: null },
      { data: null, error: { message: 'statement timeout' } },
    ];
    m.descPages = [{ data: [], error: null }];
    await expect(getForecastSitemapEntries()).rejects.toThrow(/statement timeout/);
  });
});
