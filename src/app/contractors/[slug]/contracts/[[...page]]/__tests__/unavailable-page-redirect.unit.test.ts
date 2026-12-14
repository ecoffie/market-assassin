/**
 * When loadContractsPage returns 'unavailable' for a page > 1, the page 308s to
 * the listing (page 1) instead of throwing a 5xx — the same treatment the page
 * already applies past SERVED_MAX_PAGES. Page 1 keeps the 5xx (genuinely temporary;
 * the warm cron will materialise it).
 *
 * Regression for the 2026-12-14 finding: 10 of 361 page-2 links harvested from the
 * live /contractors index return HTTP 500 because the durable table has no page-2
 * row for those contractors, and the cold-budget / live-BQ path also fails. The
 * page-1 HTML links to page 2, so a customer who clicks "Next" gets an error page.
 */
import { describe, it, expect, vi } from 'vitest';

const nav = vi.hoisted(() => ({ redirects: [] as string[] }));
vi.mock('next/navigation', () => ({
  permanentRedirect: (u: string) => { nav.redirects.push(u); throw new Error(`REDIRECT:${u}`); },
  notFound: () => { throw new Error('NOT_FOUND'); },
}));

const mock = vi.hoisted(() => ({
  reads: { load: 0 },
  recipient: {
    rollup_uei: 'UEI1',
    rollup_name: 'Hodges Transportation Inc',
    canonical_slug: 'hodges-transportation-inc',
    child_ueis: ['UEI1'],
    child_count: 1,
    cage_code: null,
    address: null,
    city: null,
    state: null,
    zip: null,
    country: null,
    total_obligated: 5_000_000,
    award_count: 75,
    transaction_count: 80,
    first_action_date: '2020-01-01',
    last_action_date: '2026-06-01',
    distinct_agency_count: 3,
    distinct_naics_count: 2,
  },
}));

vi.mock('@/lib/seo/contractor-page-data', () => ({
  resolveContractorForPage: vi.fn(async () => ({ kind: 'found', recipient: mock.recipient, liveBq: false })),
  loadContractsPage: vi.fn(async () => { mock.reads.load++; return { kind: 'unavailable', reason: 'cold-budget-exhausted' }; }),
}));

import { SERVED_MAX_PAGES } from '@/lib/awards-serving';

describe('contracts page with unavailable data', () => {
  it('page > 1 308-redirects to the listing instead of 5xx', async () => {
    const mod = await import('../page');
    const params = Promise.resolve({ slug: 'hodges-transportation-inc', page: ['2'] });
    await expect(mod.default({ params }))
      .rejects.toThrow('REDIRECT:/contractors/hodges-transportation-inc/contracts');
    expect(mock.reads.load).toBeGreaterThan(0);
  });

  it('page > 1 generateMetadata also 308-redirects', async () => {
    const mod = await import('../page');
    const params = Promise.resolve({ slug: 'hodges-transportation-inc', page: ['2'] });
    await expect(mod.generateMetadata({ params }))
      .rejects.toThrow('REDIRECT:/contractors/hodges-transportation-inc/contracts');
  });

  it('page 1 still throws SeoTemporarilyUnavailableError (keeps the 5xx)', async () => {
    const mod = await import('../page');
    const params = Promise.resolve({ slug: 'hodges-transportation-inc' });
    await expect(mod.default({ params }))
      .rejects.toThrow('SEO_TEMPORARILY_UNAVAILABLE:');
  });

  it(`page ${SERVED_MAX_PAGES + 1} still 308s before any read (unchanged)`, async () => {
    const mod = await import('../page');
    const params = Promise.resolve({ slug: 'hodges-transportation-inc', page: [String(SERVED_MAX_PAGES + 1)] });
    await expect(mod.default({ params }))
      .rejects.toThrow('REDIRECT:/contractors/hodges-transportation-inc/contracts');
  });
});