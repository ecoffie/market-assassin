/**
 * search_past_contracts: a window inside the Defense publication delay also returns matching announced awards, kept
 * apart from `awards` (never in its count or total).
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
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', ordinal: 1,
  raw_text: 'SAP National Security Services, Newtown Square, Pennsylvania, has been awarded a maximum $903,000,000 contract for cloud services. (SP4701-26-D-0035)',
  parse_status: 'parsed', contractors: [{ name: 'SAP National Security Services', small_business: false, location: 'Newtown Square, Pennsylvania' }],
  multiple_award: false, amount_usd: 903000000, action: 'award', contract_numbers: ['SP4701-26-D-0035'], primary_contract_number: 'SP4701-26-D-0035',
  modification_number: null, work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null, obligated_at_award_usd: null,
  ...o,
});
const sourceWith = (rows: DodAwardDbRow[] | Error) => {
  const searches: AnnouncedSearchFilters[] = [];
  const s: DodAwardsSource = {
    byContractNumbers: async () => [],
    search: async (f) => { searches.push(f); if (rows instanceof Error) throw rows; return rows; },
  };
  return { s, searches };
};

beforeEach(() => {
  flags.aiHint = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
  searchMock.mockReset().mockResolvedValue(empty);
});
afterEach(() => vi.useRealTimers());

describe('search_past_contracts announced_awards', () => {
  it('DLA window inside the delay: announced awards returned beside an empty awards list, not in its totals', async () => {
    const { s, searches } = sourceWith([row({})]);
    const r = await searchPastContracts({ agency: 'Defense Logistics Agency', recipient: 'SAP', date_from: '2026-09-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(r.awards).toEqual([]);
    expect(r._meta.count).toBe(0);
    expect(r._meta.total).toBe(0);
    expect(r._meta.grounded).toBe(false);
    expect(r._meta.lag_note).toBeTruthy();
    expect(r.announced_awards).toHaveLength(1);
    expect(r.announced_awards?.[0]).toMatchObject({ contract_number: 'SP4701-26-D-0035', announced_amount_usd: 903000000, announcement_date: '2026-09-30', contractors: [{ name: 'SAP National Security Services' }] });
    expect(r._meta.announced_awards).toEqual({ state: 'found', count: 1, source: 'dod_contract_announcements', window: { date_from: '2026-09-11', date_to: '2026-12-10' } });
    // The window starts 2026-09-01 but USAspending is current through 2026-09-11 (90 days): only the delay is searched.
    expect(searches[0]).toMatchObject({ date_from: '2026-09-11', date_to: '2026-12-10', component_patterns: ['%LOGIS%'], contractor: 'SAP' });
  });

  it('no agency (DoD in scope) searches every component; keyword and min amount pass through', async () => {
    const { s, searches } = sourceWith([row({})]);
    await searchPastContracts({ keyword: 'cloud services', min_value: 10_000_000, date_from: '2026-10-01' }, { announcedSource: s });
    expect(searches[0]).toMatchObject({ component_patterns: null, keyword: 'cloud services', min_amount: 10_000_000, date_to: null });
  });

  it('a civilian agency or a window older than the delay: no announced lookup, no field', async () => {
    const { s, searches } = sourceWith([row({})]);
    const va = await searchPastContracts({ agency: 'Department of Veterans Affairs', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: s });
    const old = await searchPastContracts({ agency: 'Navy', date_from: '2024-01-01', date_to: '2024-12-31' }, { announcedSource: s });
    expect(searches).toHaveLength(0);
    for (const r of [va, old]) { expect(r.announced_awards).toBeUndefined(); expect(r._meta.announced_awards).toBeUndefined(); }
  });

  it('NAICS / PSC cannot be applied to announced awards: not_checked, never a zero', async () => {
    const { s, searches } = sourceWith([row({})]);
    const r = await searchPastContracts({ agency: 'Army', naics: '236220', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(searches).toHaveLength(0);
    expect(r.announced_awards).toBeUndefined();
    expect(r._meta.announced_awards).toEqual({ state: 'not_checked', count: null, reason: 'naics_or_psc_filter' });
  });

  it('a failing lookup is unavailable (count null); an answered empty lookup is none_found', async () => {
    const down = await searchPastContracts({ agency: 'Navy', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: sourceWith(new Error('42P01 relation does not exist')).s });
    expect(down._meta.announced_awards).toMatchObject({ state: 'unavailable', count: null, reason: 'table_unavailable' });
    const none = await searchPastContracts({ agency: 'Navy', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: sourceWith([]).s });
    expect(none._meta.announced_awards).toEqual({ state: 'none_found', count: 0, source: 'dod_contract_announcements', window: { date_from: '2026-10-01', date_to: '2026-12-10' } });
    expect(none.announced_awards).toBeUndefined();
  });

  it('a multiple award shows every firm and the shared ceiling only', async () => {
    const multi = row({ contractors: [{ name: 'Alpha Corp.', small_business: false, location: 'Norfolk, Virginia' }, { name: 'Beta LLC', small_business: true, location: null }], multiple_award: true, amount_usd: 250000000, component: 'NAVY' });
    const r = await searchPastContracts({ agency: 'Navy', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: sourceWith([multi]).s });
    expect(r.announced_awards?.[0]).toMatchObject({ multiple_award: true, announced_amount_usd: null, shared_ceiling_usd: 250000000 });
    expect(r.announced_awards?.[0].contractors.map((c) => c.name)).toEqual(['Alpha Corp.', 'Beta LLC']);
  });

  it('USAspending returned awards or was unreachable: no announced lookup (no duplicates, no outage fallback)', async () => {
    const { s, searches } = sourceWith([row({})]);
    const published = { ...empty, awards: [{ awardId: 'SP470126D0035', recipientName: 'SAP', awardAmount: 903000000, agency: 'DLA' }], count: 1, totalEstimate: 1 };
    searchMock.mockResolvedValue(published);
    const has = await searchPastContracts({ agency: 'Defense Logistics Agency', date_from: '2026-09-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(has.announced_awards).toBeUndefined();
    expect(has._meta.announced_awards).toEqual({ state: 'not_checked', count: null, reason: 'usaspending_has_results' });
    searchMock.mockResolvedValue({ ...empty, degraded: true });
    const down = await searchPastContracts({ agency: 'Defense Logistics Agency', date_from: '2026-09-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(down.announced_awards).toBeUndefined();
    expect(down._meta.announced_awards).toEqual({ state: 'not_checked', count: null, reason: 'usaspending_unavailable' });
    expect(searches).toHaveLength(0);
  });

  it('a place-of-performance state query never returns work performed in another state', async () => {
    const ohioWork = row({ work_locations: 'Work will be performed in Dayton, Ohio.' }); // firm is in Pennsylvania
    const { s, searches } = sourceWith([ohioWork]);
    const pop = await searchPastContracts({ state: 'PA', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(searches[0]).toMatchObject({ state_name: 'Pennsylvania', state_scope: 'pop' });
    expect(pop.announced_awards).toBeUndefined();
    expect(pop._meta.announced_awards).toMatchObject({ state: 'none_found', count: 0, state_scope: 'pop' });
    const firm = await searchPastContracts({ state: 'PA', state_scope: 'recipient', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(firm.announced_awards).toHaveLength(1);
    expect(firm._meta.announced_awards).toMatchObject({ state: 'found', state_scope: 'recipient' });
  });

  it('state_scope "both" with a PA firm and unknown work_locations queried for VA reports location_unknown: 1', async () => {
    const paFirmUnknownWork = row({ work_locations: null }); // firm is in Newtown Square, Pennsylvania
    const { s } = sourceWith([paFirmUnknownWork]);
    const r = await searchPastContracts({ state: 'VA', state_scope: 'both', date_from: '2026-10-01', date_to: '2026-12-10' }, { announcedSource: s });
    expect(r.announced_awards).toBeUndefined();
    expect(r._meta.announced_awards).toMatchObject({ state: 'none_found', count: 0, state_scope: 'both', location_unknown: 1 });
  });

  it('surfaces complete: false in _meta.announced_awards when the post-filtered overfetch cap is filled', async () => {
    const cappedSource = (includeOneMatch: boolean): DodAwardsSource => ({
      byContractNumbers: async () => [],
      search: async (_f, fetchLimit) =>
        Array.from({ length: fetchLimit }, (_, i) =>
          row({
            id: String(i).padStart(32, '0'),
            work_locations: includeOneMatch && i === 0
              ? 'Work will be performed in Norfolk, Virginia.'
              : 'Work will be performed in Dayton, Ohio.',
          }),
        ),
    });
    const foundCapped = await searchPastContracts(
      { state: 'VA', limit: 2, date_from: '2026-10-01', date_to: '2026-12-10' },
      { announcedSource: cappedSource(true) },
    );
    expect(foundCapped.announced_awards).toHaveLength(1);
    expect(foundCapped._meta.announced_awards).toMatchObject({ state: 'found', count: 1, complete: false });

    const noneCapped = await searchPastContracts(
      { state: 'VA', limit: 2, date_from: '2026-10-01', date_to: '2026-12-10' },
      { announcedSource: cappedSource(false) },
    );
    expect(noneCapped.announced_awards).toBeUndefined();
    expect(noneCapped._meta.announced_awards).toMatchObject({ state: 'none_found', count: 0, complete: false });
  });

  it('preserves parse_status: "partial" on returned announced_awards and flags it in _ai_hint', async () => {
    const partial = row({ parse_status: 'partial', amount_usd: null });
    flags.aiHint = true;
    const r = await searchPastContracts(
      { agency: 'Defense Logistics Agency', date_from: '2026-10-01', date_to: '2026-12-10' },
      { announcedSource: sourceWith([partial]).s },
    );
    expect(r.announced_awards).toHaveLength(1);
    expect(r.announced_awards?.[0].parse_status).toBe('partial');
    expect(r._ai_hint?.summary).toContain('announced by DoD; not yet in the federal award record');
    expect(r._ai_hint?.summary).toMatch(/partial/i);
    expect(r._ai_hint?.how_to_use).toContain('announced by DoD; not yet in the federal award record');
    expect(r._ai_hint?.how_to_use).not.toContain('No grounded results');
  });
});
