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
