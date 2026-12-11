/**
 * get_expiring_contracts carries follow_on_timing on every standalone contract: the recorded end date inside 90 days,
 * a window beyond it, with the T6 evidence note (82 hand-confirmed recompetes). Display logic on end date + today only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));

import { expiringContracts, EXPIRING_PRESENTATION } from './expiring-contracts';
import { FOLLOW_ON_TIMING_RULE } from '@/lib/recompete/recompete-timing';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

const WINDOW = { after: '2026-12-11', through: '2028-06-11', as_of: '2026-12-11', months: 18 };
const base = {
  piid: 'X', incumbent_name: 'Holder', awarding_agency: 'Department of Veterans Affairs', awarding_sub_agency: null,
  naics_code: '541512', place_of_performance_state: 'VA', place_of_performance_city: 'Richmond', total_obligation: 100000,
  description: 'it support', award_kind: 'standalone_contract', parent_vehicle_piid: null, parent_vehicle_id: null,
};
const rows = [
  { ...base, contract_id: 'NEAR', period_of_performance_current_end: '2027-02-01' },   // 52 days
  { ...base, contract_id: 'MID', period_of_performance_current_end: '2027-06-01' },    // 172 days
  { ...base, contract_id: 'FAR', period_of_performance_current_end: '2028-01-15' },    // 400 days
];

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockResolvedValue({ contracts: rows, total: 3, count: 3, duplicates_collapsed: 0, degraded: false, window: WINDOW });
});

describe('get_expiring_contracts follow_on_timing', () => {
  it('bands each contract by days to its end date on record', async () => {
    const r = await expiringContracts({ naics: '541512' }, { vehicleLookup: async () => null });
    const by = Object.fromEntries(r.contracts.map((c) => [c.contract_id, c.follow_on_timing]));
    expect(by.NEAR).toMatchObject({ band: 'near', window_start: '2027-02-01', window_end: '2027-02-01' });
    expect(by.MID).toMatchObject({ band: 'window', window_start: '2027-03-03', window_end: '2027-08-30', likely_extended: false });
    expect(by.FAR).toMatchObject({ band: 'likely_extended', window_start: '2027-10-17', window_end: null, likely_extended: true });
    for (const t of Object.values(by)) expect(t!.basis).toContain('82 hand-confirmed recompetes');
  });

  it('never invents a solicitation date', async () => {
    const r = await expiringContracts({ naics: '541512' }, { vehicleLookup: async () => null });
    for (const c of r.contracts) {
      expect((c as { estimated_recompete_date?: unknown }).estimated_recompete_date ?? null).toBeNull();
    }
  });

  it('the host rules carry the follow-on timing rule', () => {
    expect(EXPIRING_PRESENTATION.host_rules).toContain(FOLLOW_ON_TIMING_RULE);
    expect(FOLLOW_ON_TIMING_RULE).toMatch(/never a single date/);
    expect(FOLLOW_ON_TIMING_RULE).toMatch(/Never present it as the solicitation or re-bid date/);
  });
});
