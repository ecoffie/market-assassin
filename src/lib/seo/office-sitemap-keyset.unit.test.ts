/** Office sitemap hub entries: keyset paging (2026-12-14).
 *  Same fix as the opportunities sitemap (PR #3460): the active-notice drain pages by notice_id,
 *  never by OFFSET, so each page costs about what page 0 costs. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  pages: [] as Array<{ data: unknown[] | null; error: { message: string } | null }>,
  dirPages: [] as Array<{ data: unknown[] | null; error: { message: string } | null }>,
  orders: [] as string[],
  ranges: [] as number[],
  gtCalls: [] as string[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q; q.eq = () => q; q.not = () => q;
      q.gt = (_c: string, v: string) => { m.gtCalls.push(v); return q; };
      q.order = (c: string) => { m.orders.push(c); return q; };
      q.range = (from: number) => { m.ranges.push(from); return Promise.resolve(m.pages.shift() ?? { data: [], error: null }); };
      q.limit = () => Promise.resolve(m.pages.shift() ?? { data: [], error: null });
      q.in = () => Promise.resolve(m.dirPages.shift() ?? { data: [], error: null });
      return q;
    },
  }),
}));

vi.mock('@/lib/seo/office-gate', () => ({
  officeIndexable: () => true,
  officeSitemapEligible: () => true,
  isDodOffice: () => true,
  dodaacPrefixOf: (s: string | null) => (s && s.length >= 6 ? s.slice(0, 6).toUpperCase() : null),
}));

vi.mock('@/lib/gov-contacts/agency-key', () => ({
  isValidDodaac: (s: string) => /^[A-Z0-9]{6}$/.test(s),
}));

vi.mock('@/lib/gov-contacts/office-name', () => ({
  normalizeOfficeName: (s: string) => s,
}));

vi.mock('@/lib/seo/sitemap-xml', () => ({
  latestLastmod: (dates: (string | null)[]) => dates.filter(Boolean).sort().pop() ?? null,
}));

import { getOfficeHubEntries } from './offices';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  m.pages = []; m.dirPages = []; m.orders = []; m.ranges = []; m.gtCalls = [];
});

describe('getOfficeHubEntries — keyset paging', () => {
  // Production 2026-12-14: /sitemap-offices.xml took 28–29 s cold (528 URLs) because OFFSET
  // pages re-walked every earlier active row. Keyset paging (notice_id > last) makes each
  // page cost about what page 0 costs (same fix as the opportunities sitemap, PR #3460).
  it('pages by notice_id keyset, never by offset', async () => {
    const mkRow = (i: number) => ({
      notice_id: `NID-${String(i).padStart(5, '0')}`,
      solicitation_number: `W912PL${String(i).padStart(4, '0')}R0001`,
      posted_date: '2025-06-01',
    });
    m.pages = [
      { data: Array.from({ length: 1000 }, (_, i) => mkRow(i)), error: null },
      { data: Array.from({ length: 1000 }, (_, i) => mkRow(1000 + i)), error: null },
      { data: Array.from({ length: 500 }, (_, i) => mkRow(2000 + i)), error: null },
    ];
    m.dirPages = [{ data: [{ dodaac: 'W912PL', display_name: 'USACE Los Angeles', agency: 'Department of Defense', sub_agency: 'Army' }], error: null }];

    const entries = await getOfficeHubEntries();
    // No .range() calls — keyset, not offset
    expect(m.ranges).toEqual([]);
    // .gt('notice_id', cursor) for pages after the first, with the last notice_id of each full page
    expect(m.gtCalls).toEqual(['NID-00999', 'NID-01999']);
    // All reads ordered by notice_id
    expect(m.orders.every((o) => o === 'notice_id')).toBe(true);
    // The office is listed
    expect(entries).toHaveLength(1);
    expect(entries[0].dodaac).toBe('W912PL');
  });

  it('throws on a read error instead of returning a partial set', async () => {
    m.pages = [
      { data: Array.from({ length: 1000 }, (_, i) => ({ notice_id: `NID-${i}`, solicitation_number: 'W912PL26R0001', posted_date: '2025-06-01' })), error: null },
      { data: null, error: { message: 'statement timeout' } },
    ];
    await expect(getOfficeHubEntries()).rejects.toThrow(/statement timeout/);
  });
});
