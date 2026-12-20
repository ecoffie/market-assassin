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
    const r = await announcedAwardsForWindow({ congressional_district: 'MS-02', lag_from: '2020-10-01' }, null);
    expect(r.meta).toMatchObject({ state: 'not_checked', reason: 'district_filter' });
  });
});

/**
 * Regression (Codex live review of #3529, FY2025): a district_current NC-06 search returned awards reporting
 * district 06 (40), 08 (9) and 12 (1). The reported code is the district at the time of the award; the row
 * must keep the searched district separately and flag the difference, never relabel it.
 */
describe('redistricted awards under district_current', () => {
  const row = (id: string, reported?: string) => ({
    awardId: id, recipientName: `R${id}`, awardAmount: 1_000_000, agency: 'DOD', popState: 'NC', generatedId: id,
    ...(reported !== undefined ? { popCongressionalDistrictOriginal: reported } : {}),
  });
  const page = (rows: unknown[]) => ({ awards: rows, count: rows.length, totalEstimate: rows.length, totalIsCount: true, degraded: false, requestsFired: 1 });

  it('keeps the searched district apart from the reported one and counts the differences', async () => {
    searchMock.mockResolvedValue(page([row('A', '06'), row('B', '08'), row('C', '12'), row('D', '6'), row('E')]));
    const r = await searchPastContracts({ congressional_district: 'NC-06' });
    const m = Object.fromEntries(r.awards.map((a) => [a.awardId, a.districtMatch]));
    expect(m.A).toEqual({ filter: 'NC-06', basis: 'current', side: 'pop', reported: '06', differs: false });
    expect(m.B).toMatchObject({ filter: 'NC-06', reported: '08', differs: true });
    expect(m.C).toMatchObject({ filter: 'NC-06', reported: '12', differs: true });
    expect(m.D).toMatchObject({ reported: '06', differs: false }); // "6" as reported is district 06
    expect(m.E).toMatchObject({ reported: null, differs: null }); // not reported: unknown, never assumed
    // The reported code itself is untouched: it is the district at the time of the award.
    expect(r.awards.find((a) => a.awardId === 'B')?.popCongressionalDistrictOriginal).toBe('08');
    expect((r._meta.applied_filters?.congressional_district as Record<string, unknown>).returned_rows_reported_district)
      .toEqual({ differs_from_filter: 2, same_as_filter: 2, not_reported_or_unknown: 1 });
    expect(r._ai_hint?.summary).toContain('2 of 5 rows report a different district than NC-06');
    expect(r._ai_hint?.key_caveats.join(' ')).toContain('never present a reported district as the district searched');
  });

  it('recipient side compares the recipient district', async () => {
    searchMock.mockResolvedValue(page([{ ...row('A'), recipientCongressionalDistrictOriginal: '08' }]));
    const r = await searchPastContracts({ congressional_district: 'NC-06', state_scope: 'recipient' });
    expect(r.awards[0].districtMatch).toMatchObject({ side: 'recipient', reported: '08', differs: true });
  });

  it('side "both" cannot know which side matched, so differs is null', async () => {
    searchMock.mockResolvedValue(page([row('A', '08')]));
    const r = await searchPastContracts({ congressional_district: 'NC-06', state_scope: 'both' });
    expect(r.awards[0].districtMatch).toMatchObject({ side: 'both', reported: null, differs: null });
  });

  it('no district filter → no districtMatch on rows', async () => {
    searchMock.mockResolvedValue(page([row('A', '08')]));
    const r = await searchPastContracts({ state: 'NC' });
    expect(r.awards[0].districtMatch).toBeUndefined();
  });
});
