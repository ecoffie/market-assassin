/**
 * A listed contractor's pages read stored facts first and never start BigQuery, whatever the cache answers.
 * An unlisted contractor keeps the old path (cache, then one unit of the daily cold budget).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { paged, budget, resolve } = vi.hoisted(() => ({ paged: vi.fn(), budget: vi.fn(async () => false), resolve: vi.fn() }));
vi.mock('@/lib/bigquery/recipients', async (orig) => ({
  ...(await orig<typeof import('@/lib/bigquery/recipients')>()),
  getPaginatedAwardsForRecipient: paged,
}));
vi.mock('@/lib/seo/seo-unavailable', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/seo-unavailable')>()),
  takeSeoColdBudget: budget,
}));
vi.mock('@/lib/seo/served-slugs', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/served-slugs')>()),
  recordWarmMiss: vi.fn(async () => {}),
}));
vi.mock('@/lib/seo/contractor-resolve', () => ({ resolveContractor: resolve }));

import { loadContractorFacts } from '@/lib/seo/contractor-facts';
import { loadContractsPage, resolveContractorForPage } from '@/lib/seo/contractor-page-data';

const LISTED = 'ernst-and-young-llp';
const facts = async () => (await loadContractorFacts(LISTED))!;
// The loader re-uses a settled answer briefly, keyed by page and size: each case asks a different size.
let size = 100;

describe('listed contractor', () => {
  beforeEach(() => { vi.clearAllMocks(); size += 1; });

  it('is identified by its stored facts, without the resolver', async () => {
    const r = await resolveContractorForPage(LISTED);
    expect(r).toMatchObject({ kind: 'found', liveBq: false, recipient: { canonical_slug: LISTED } });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('shows the cached page with its full count when the cache has it', async () => {
    const f = await facts();
    paged.mockResolvedValue({ state: 'ok', rows: f.recentAwards, total: 777 });
    expect(await loadContractsPage(f.recipient, 1, size)).toMatchObject({ kind: 'ok', total: 777 });
  });

  it.each([
    ['cold', { state: 'cold', rows: [], total: 0 }],
    ['failed', { state: 'failed', rows: [], total: 0 }],
    ['a zero that contradicts the facts', { state: 'ok', rows: [], total: 0 }],
  ])('page 1 falls back to the stored award actions: %s', async (_n, answer) => {
    const f = await facts();
    paged.mockResolvedValue(answer);
    const r = await loadContractsPage(f.recipient, 1, size);
    expect(r).toMatchObject({ kind: 'ok', total: null, asOf: f.awardsThrough });
    expect(r.kind === 'ok' && r.rows.length).toBe(f.recentAwards.length);
    expect(paged).toHaveBeenCalledTimes(1); // no second, live call
    expect(budget).not.toHaveBeenCalled();
  });

  it.each([
    ['cold', 'listed-page-cold'],
    ['ok', 'listed-page-empty'],
  ])('a later page with no rows (%s) is unavailable, never an empty table', async (state, reason) => {
    const f = await facts();
    paged.mockResolvedValue({ state, rows: [], total: 0 });
    expect(await loadContractsPage(f.recipient, 2, size)).toEqual({ kind: 'unavailable', reason });
    expect(budget).not.toHaveBeenCalled();
  });
});

describe('unlisted contractor', () => {
  it('uses the resolver, and a cold page asks for the daily budget', async () => {
    vi.clearAllMocks();
    resolve.mockResolvedValue({ kind: 'not_found' });
    expect(await resolveContractorForPage('not-a-listed-company')).toEqual({ kind: 'not_found' });
    const f = await facts();
    paged.mockResolvedValue({ state: 'cold', rows: [], total: 0 });
    const other = { ...f.recipient, canonical_slug: 'not-a-listed-company', rollup_uei: 'UNLISTED0001' };
    expect(await loadContractsPage(other, 1, 50)).toEqual({ kind: 'unavailable', reason: 'cold-budget-exhausted' });
    expect(budget).toHaveBeenCalledTimes(1);
  });
});
