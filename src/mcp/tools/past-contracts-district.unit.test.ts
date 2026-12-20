/**
 * search_past_contracts congressional_district (2026-12-20). The district is parsed to (state, two-digit
 * code), threaded into every USASpending call, echoed in applied_filters with its basis, and never applied
 * to DoD announced awards (they carry no district).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const searchMock = vi.fn();
vi.mock('@/lib/usaspending/awards-search', () => ({
  searchAwardsByLocation: (args: unknown) => searchMock(args),
  normalizePiidPrefix: (v: string | undefined | null) => (v ? String(v).toUpperCase() : null),
}));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: true } }));

import { searchPastContracts, announcedAwardsForWindow } from './past-contracts';

const award = { recipientName: 'ERDC CONTRACTOR', awardAmount: 2_000_000, agency: 'DOD', popState: 'MS', generatedId: 'X' };
const hit = { awards: [award], count: 1, totalEstimate: 1, totalIsCount: true, degraded: false, requestsFired: 1 };

beforeEach(() => searchMock.mockReset());

describe('congressional_district', () => {
  it('"MS-02" sets state MS + district "02" (current basis) on the search', async () => {
    searchMock.mockResolvedValue(hit);
    const r = await searchPastContracts({ congressional_district: 'MS-02' });
    const args = searchMock.mock.calls[0][0];
    expect(args.state).toBe('MS');
    expect(args.district).toBe('02');
    expect(args.districtBasis).toBe('current');
    expect(r._meta.applied_filters?.congressional_district).toMatchObject({ value: 'MS-02', scope: 'pop', basis: 'current' });
    expect(r.queried.congressional_district).toBe('MS-02');
    expect(r._ai_hint?.summary).toContain('congressional district MS-02');
  });

  it('district_basis "original" is passed through', async () => {
    searchMock.mockResolvedValue(hit);
    await searchPastContracts({ congressional_district: 'MS-02', district_basis: 'original' });
    expect(searchMock.mock.calls[0][0].districtBasis).toBe('original');
  });

  it('a bare "02" uses the state argument', async () => {
    searchMock.mockResolvedValue(hit);
    await searchPastContracts({ state: 'Mississippi', congressional_district: '02' });
    expect(searchMock.mock.calls[0][0]).toMatchObject({ state: 'MS', district: '02' });
  });

  it('a conflicting state is reported and the district state is used', async () => {
    searchMock.mockResolvedValue(hit);
    const r = await searchPastContracts({ state: 'FL', congressional_district: 'MS-02' });
    expect(searchMock.mock.calls[0][0].state).toBe('MS');
    expect(r._meta.ignored_args?.some((a) => a.arg === 'state')).toBe(true);
  });

  it('an unparseable district is ignored and reported, never guessed', async () => {
    searchMock.mockResolvedValue(hit);
    const r = await searchPastContracts({ congressional_district: 'MS-99' });
    expect(searchMock.mock.calls[0][0].district).toBeUndefined();
    expect(r._meta.ignored_args?.some((a) => a.arg === 'congressional_district')).toBe(true);
    expect(r._meta.applied_filters?.congressional_district).toBeUndefined();
  });

  it('the auto-widen retry keeps the district', async () => {
    searchMock
      .mockResolvedValueOnce({ awards: [], count: 0, totalEstimate: 0, degraded: false, requestsFired: 1 })
      .mockResolvedValueOnce(hit);
    await searchPastContracts({ congressional_district: 'MS-02' });
    expect(searchMock.mock.calls[1][0]).toMatchObject({ stateScope: 'both', district: '02' });
  });

  it('announced awards are not checked under a district filter (they state no district)', async () => {
    const r = await announcedAwardsForWindow({ congressional_district: 'MS-02', lag_from: '2026-10-01' }, null);
    expect(r.meta).toMatchObject({ state: 'not_checked', reason: 'district_filter' });
  });
});
