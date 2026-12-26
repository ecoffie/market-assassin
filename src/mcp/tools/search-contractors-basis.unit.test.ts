import { describe, it, expect, vi } from 'vitest';

const searchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/bigquery/recipients', async (orig) => ({ ...(await orig<typeof import('@/lib/bigquery/recipients')>()), searchRecipients: searchMock }));

import { searchContractors } from './search-contractors';

describe('search_contractors: every row and _meta state what total_obligated covers (D2)', () => {
  it('no-NAICS (company-wide) path', async () => {
    searchMock.mockResolvedValue({ total: 1, status: 'success_nonzero', coverage: { source: 'recipients' }, rows: [{ recipient_uei: 'U', recipient_name: 'SUMMIT', total_obligated: 24_700_000, award_count: 9, distinct_agency_count: 2, distinct_naics_count: 0 }] });
    const r = await searchContractors({ keyword: 'summit' });
    expect(r._meta.total_obligated_basis).toMatch(/COMPANY-WIDE/);
    expect(r.contractors[0].total_obligated_basis).toBe(r._meta.total_obligated_basis);
  });
  it('NAICS path names the NAICS', async () => {
    searchMock.mockResolvedValue({ total: 1, status: 'success_nonzero', coverage: { source: 'players_canonical' }, rows: [{ recipient_uei: 'U', recipient_name: 'LIM', total_obligated: 20_570_000, award_count: 4, distinct_agency_count: 1, distinct_naics_count: 0 }] });
    const r = await searchContractors({ naics: '541330' });
    expect(r.contractors[0].total_obligated_basis).toMatch(/NAICS 541330 only/);
  });

});

describe('search_contractors: masked USAspending placeholders are never contractors (#3518)', () => {
  it('splits DOMESTIC / FOREIGN AWARDEES (UNDISCLOSED) out of the ranking and discloses their dollars', async () => {
    const row = (name: string, amt: number) => ({ recipient_uei: null, recipient_name: name, total_obligated: amt, award_count: 1, distinct_agency_count: 1, distinct_naics_count: 0 });
    searchMock.mockResolvedValue({ total: 3, status: 'success_nonzero', coverage: { source: 'recipients' }, rows: [
      row('DOMESTIC AWARDEES (UNDISCLOSED)', 10_700_000_000), row('LOCKHEED MARTIN CORPORATION', 9_000_000_000), row('FOREIGN AWARDEES (UNDISCLOSED)', 8_340_000),
    ] });
    const r = await searchContractors({ keyword: 'a' });
    expect(r.contractors.map((c) => c.recipient_name)).toEqual(['LOCKHEED MARTIN CORPORATION']);
    expect(r._meta.count).toBe(1);
    expect(r.masked_recipients).toEqual({ count: 2, total_obligated: 10_708_340_000, names: ['DOMESTIC AWARDEES (UNDISCLOSED)', 'FOREIGN AWARDEES (UNDISCLOSED)'] });
  });
  it('a placeholder inside a small window never empties it: fetch with headroom, trim to limit after the split (Codex P2)', async () => {
    const row = (name: string, amt: number) => ({ recipient_uei: null, recipient_name: name, total_obligated: amt, award_count: 1, distinct_agency_count: 1, distinct_naics_count: 0 });
    searchMock.mockImplementation(async (opts: { limit: number }) => ({
      total: 3, status: 'success_nonzero', coverage: { source: 'recipients' },
      rows: [row('DOMESTIC AWARDEES (UNDISCLOSED)', 10_700_000_000), row('LOCKHEED MARTIN CORPORATION', 9_000_000_000), row('RAYTHEON COMPANY', 8_000_000_000)].slice(0, opts.limit),
    }));
    const r = await searchContractors({ keyword: 'a', limit: 1 });
    expect(r.contractors.map((c) => c.recipient_name)).toEqual(['LOCKHEED MARTIN CORPORATION']);
    expect(r._meta.grounded).toBe(true);
    expect(r.masked_recipients?.names).toEqual(['DOMESTIC AWARDEES (UNDISCLOSED)']);
    expect(searchMock.mock.calls.at(-1)?.[0].limit).toBe(11);
    searchMock.mockReset();
  });
  it('no placeholder → masked_recipients is null', async () => {
    searchMock.mockResolvedValue({ total: 1, status: 'success_nonzero', coverage: { source: 'recipients' }, rows: [{ recipient_uei: 'U', recipient_name: 'SUMMIT', total_obligated: 1, award_count: 1, distinct_agency_count: 1, distinct_naics_count: 0 }] });
    expect((await searchContractors({ keyword: 'summit' })).masked_recipients).toBeNull();
  });
});
