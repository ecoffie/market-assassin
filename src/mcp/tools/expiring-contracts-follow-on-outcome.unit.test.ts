/**
 * get_expiring_contracts carries follow_on_outcome per contract, read through the #3153 guard: unknown with no query while
 * no source is verified; kept / lost when a fixture source is verified; never lit by an unverified source.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));
const getReadClient = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient }));

import { expiringContracts, EXPIRING_PRESENTATION } from './expiring-contracts';
import { FOLLOW_ON_OUTCOME_RULE } from '@/lib/recompete/follow-on-outcome';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

const WINDOW = { after: '2026-12-11', through: '2028-06-11', as_of: '2026-12-11', months: 18 };
const base = {
  incumbent_name: 'Holder', awarding_agency: 'Department of Veterans Affairs', awarding_sub_agency: null, naics_code: '541512',
  place_of_performance_state: 'VA', place_of_performance_city: 'Richmond', total_obligation: 100000, description: 'it support',
  award_kind: 'standalone_contract', parent_vehicle_piid: null, parent_vehicle_id: null, period_of_performance_current_end: '2027-02-01',
};
const rows = [
  { ...base, contract_id: 'C1', piid: 'P1', incumbent_uei: 'UEI1' },
  { ...base, contract_id: 'C2', piid: 'P2', incumbent_uei: 'UEI2' },
  { ...base, contract_id: 'C3', piid: 'P3', incumbent_uei: 'UEI3' },
];
const links = [
  { predecessor_piid: 'P1', piid: 'F1', incumbent_name: 'Holder', incumbent_uei: 'UEI1', data_source: 'usaspending_followon_v2', period_of_performance_start: '2027-02-02' },
  { predecessor_piid: 'P2', piid: 'F2', incumbent_name: 'Winner Inc', incumbent_uei: 'ZZZ', data_source: 'usaspending_followon_v2', period_of_performance_start: '2027-02-02' },
  { predecessor_piid: 'P3', piid: 'F3', incumbent_name: 'Legacy Co', incumbent_uei: 'QQQ', data_source: 'usaspending_followon', period_of_performance_start: '2027-02-02' },
];
function linkClient() {
  const builder: Record<string, unknown> = {};
  for (const m of ['select', 'in']) builder[m] = () => builder;
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: links, error: null });
  return { from: vi.fn(() => builder) };
}

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockResolvedValue({ contracts: rows, total: 3, count: 3, duplicates_collapsed: 0, degraded: false, window: WINDOW });
  getReadClient.mockReset();
});

describe('get_expiring_contracts follow_on_outcome', () => {
  it('today: every contract is unknown and no client is even created', async () => {
    const r = await expiringContracts({ naics: '541512' }, { vehicleLookup: async () => null });
    expect(r.contracts.map((c) => c.follow_on_outcome?.status)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(getReadClient).not.toHaveBeenCalled();
  });

  it('a verified source lights it up; an unverified one never does', async () => {
    getReadClient.mockReturnValue(linkClient());
    const r = await expiringContracts({ naics: '541512' }, { vehicleLookup: async () => null, verifiedFollowOnSources: ['usaspending_followon_v2'] });
    const by = Object.fromEntries(r.contracts.map((c) => [c.piid, c.follow_on_outcome]));
    expect(by.P1).toMatchObject({ status: 'kept', label: 'Kept by the incumbent' });
    expect(by.P2).toMatchObject({ status: 'lost', label: 'Lost to Winner Inc' });
    expect(by.P3).toMatchObject({ status: 'unknown' });
  });

  it('the host rules carry the outcome rule', () => {
    expect(EXPIRING_PRESENTATION.host_rules).toContain(FOLLOW_ON_OUTCOME_RULE);
  });
});
