/**
 * find_capable_contractors totals (Agent 4 / Claude Local, 2026-11-28, measured against USAspending):
 *   CAO-DAC: Mindy 21.00M = gross positive; USAspending net 18.01M.
 *   Summit J36HXHWD8JY5 / 561210: Mindy 24.74M = CONT_AWD 7.49M + 6 GSA PBS IDVs (CONT_IDV_*) 17.2M; USAspending 7.93M net.
 *   LIM: one duplicated txn_id in the warehouse.
 */
import { describe, it, expect, vi } from 'vitest';

const captured: Array<{ query: string; cacheKey: string }> = [];
vi.mock('./cache', async (orig) => ({
  ...(await orig<typeof import('./cache')>()),
  queryCached: vi.fn(async (o: { query: string; cacheKey: string }) => { captured.push({ query: o.query, cacheKey: o.cacheKey }); return []; }),
  bqResultState: vi.fn(() => 'ok'),
  bqUnavailable: vi.fn(() => false),
}));

const { findCapableSmallBusinesses, capableTotalsBasis } = await import('./recipients');

describe('findCapableSmallBusinesses SQL', () => {
  it('net, contract awards only, IDV separate, each txn once, positive-only counts, cache v3', async () => {
    captured.length = 0;
    await findCapableSmallBusinesses({ naics: '561210', state: 'VA', liveBq: true });
    const q = captured.find((c) => c.cacheKey.startsWith('smb-capable:'))!;
    expect(q).toBeTruthy();
    expect(q.cacheKey).toMatch(/:v3$/);
    // No row-level positive filter anywhere in a WHERE clause.
    expect(q.query).not.toMatch(/WHERE\s+obligation_amount\s*>\s*0/);
    expect(q.query).toMatch(/SUM\(IF\(STARTS_WITH\(award_id, 'CONT_AWD_'\), obligation_amount, 0\)\) AS total_obligated/);
    expect(q.query).toMatch(/SUM\(IF\(STARTS_WITH\(award_id, 'CONT_IDV_'\), obligation_amount, 0\)\) AS idv_direct_obligated/);
    expect(q.query).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q.query).toMatch(/COUNT\(DISTINCT IF\(obligation_amount > 0, award_id, NULL\)\) AS award_count/);
    // The $25M screen applies to the contract-award total, not to IDV obligations.
    expect(q.query).toMatch(/SUM\(IF\(STARTS_WITH\(award_id, 'CONT_AWD_'\), obligation_amount, 0\)\) <= @maxObligated/);
    const count = captured.find((c) => c.cacheKey.startsWith('smb-capable-count:'))!;
    expect(count.cacheKey).toMatch(/:v3$/);
  });
});

describe('capableTotalsBasis', () => {
  it('says net, contract awards only, all years, the codes, and that the list is firms UNDER the cutoff', () => {
    const b = capableTotalsBasis({ naics: '561210', state: 'VA' });
    expect(b.total_obligated_basis).toMatch(/Net obligations .* contract awards only \(IDV-level obligations excluded, reported as idv_direct_obligated.* all fiscal years .* NAICS 561210, firms with HQ in VA; each transaction counted once/);
    expect(b.cutoff_note).toMatch(/\$25M or less/);
    expect(b.cutoff_note).toMatch(/NOT a list of the largest firms/);
    expect(capableTotalsBasis({ psc: 'S201', maxObligated: 100_000_000 }).cutoff_note).toMatch(/\$100M or less/);
  });
});
