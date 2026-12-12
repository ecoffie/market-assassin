/**
 * search_past_contracts: an announced modification to an older contract is not a new award (post-merge Codex finding
 * on #3192). Its amount is the modification's and its date is not the award date, so it is left out of
 * announced_awards and counted in _meta.announced_awards.modifications_excluded (the omission is never silent).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const searchMock = vi.fn();
vi.mock('@/lib/usaspending/awards-search', async (orig) => {
  const real = await orig<typeof import('@/lib/usaspending/awards-search')>();
  return { ...real, searchAwardsByLocation: (a: unknown) => searchMock(a) };
});
vi.mock('@/lib/usaspending/freshness', async (orig) => {
  const real = await orig<typeof import('@/lib/usaspending/freshness')>();
  return { ...real, fetchUsaSpendingLastUpdated: async () => '2026-12-09' };
});
const flags = vi.hoisted(() => ({ aiHint: false }));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: flags }));

import { searchPastContracts } from './past-contracts';
import type { AnnouncedSearchFilters, DodAwardDbRow, DodAwardsSource } from '@/lib/dod-contracts/lookup';

const empty = { awards: [], count: 0, totalEstimate: 0, totalIsCount: true, degraded: false, requestsFired: 1 };
const row = (o: Partial<DodAwardDbRow>): DodAwardDbRow => ({
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2026-10-15', component: 'ARMY', ordinal: 1,
  raw_text: 'Sample Builders Inc., Mobile, Alabama, was awarded a $40,000,000 firm-fixed-price contract for levee repair. (W912EQ-27-C-0002)',
  parse_status: 'parsed', contractors: [{ name: 'Sample Builders Inc.', small_business: false, location: 'Mobile, Alabama' }],
  multiple_award: false, amount_usd: 40000000, action: 'award', contract_numbers: ['W912EQ-27-C-0002'], primary_contract_number: 'W912EQ-27-C-0002',
  modification_number: null, work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
  ...o,
});
const MOD = row({
  id: 'c'.repeat(32), ordinal: 2, action: 'modification', modification_number: 'P00004', amount_usd: 12500000,
  raw_text: 'Sample Builders Inc., Mobile, Alabama, was awarded a $12,500,000 modification (P00004) to contract W912EQ-25-C-0001 for levee repair. (W912EQ-25-C-0001)',
  contract_numbers: ['W912EQ-25-C-0001'], primary_contract_number: 'W912EQ-25-C-0001',
});
const sourceWith = (rows: DodAwardDbRow[]) => {
  const searches: AnnouncedSearchFilters[] = [];
  const s: DodAwardsSource = { byContractNumbers: async () => [], search: async (f) => { searches.push(f); return rows; } };
  return { s, searches };
};
const INPUT = { agency: 'Army', keyword: 'levee', date_from: '2026-10-01', date_to: '2026-12-10' };

beforeEach(() => {
  flags.aiHint = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
  searchMock.mockReset().mockResolvedValue(empty);
});
afterEach(() => vi.useRealTimers());

describe('search_past_contracts announced modifications', () => {
  it('a modification to an older contract is left out of announced_awards and counted', async () => {
    const { s, searches } = sourceWith([row({}), MOD]);
    const r = await searchPastContracts(INPUT, { announcedSource: s });
    expect(searches[0]).toMatchObject({ exclude_modifications: true });
    expect(r.announced_awards?.map((a) => a.contract_number)).toEqual(['W912EQ-27-C-0002']);
    expect(r.announced_awards?.some((a) => a.action === 'modification')).toBe(false);
    expect(r._meta.announced_awards).toMatchObject({ state: 'found', count: 1, modifications_excluded: 1 });
  });

  it('only a modification in the window: none_found with the count, and the hint says it is not a new award', async () => {
    flags.aiHint = true;
    const { s } = sourceWith([MOD]);
    const r = await searchPastContracts(INPUT, { announcedSource: s });
    expect(r.announced_awards).toBeUndefined();
    expect(r._meta.announced_awards).toMatchObject({ state: 'none_found', count: 0, modifications_excluded: 1 });
    // Inside the publication delay the window is never a verified zero.
    expect(r._meta.result_state).toBe('partial');
    expect(r._ai_hint?.summary).toContain('1 announced modification to existing contracts is not listed (not new awards).');
  });

  it('no modification in the window: no count field', async () => {
    const { s } = sourceWith([row({})]);
    const r = await searchPastContracts(INPUT, { announcedSource: s });
    expect(r._meta.announced_awards?.modifications_excluded).toBeUndefined();
  });
});
