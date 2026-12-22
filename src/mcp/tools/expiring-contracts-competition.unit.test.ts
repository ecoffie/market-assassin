import { competitionUpdateFor } from '@/lib/recompete/competition-backfill';
/**
 * get_expiring_contracts: each returned award carries how it was competed, from its own record. The row columns
 * competition_type / number_of_offers are 0% filled by the sync (15/15 VA HVAC rows empty, 2026-11-27).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));
// The DEFAULT competition lookup (used when an intent turns the lookups on and the caller passed none) calls
// USASpending. Stub only that function, so the "intent turns the lookups on" test exercises the default path without
// a real network call (it tripped tests/setup/no-network.ts as an unhandled error on main and blocked the gate).
vi.mock('@/lib/opportunities/competition-facts', async (orig) => ({
  ...(await orig<typeof import('@/lib/opportunities/competition-facts')>()),
  usaspendingCompetitionLookup: vi.fn(async () => null),
}));

import { expiringContracts, COMPETITION_LOOKUP_CAP, orderLookupCandidates, intentMatch, matchesEligibleSetAsides } from './expiring-contracts';
import type { AwardCompetitionFields } from '@/lib/opportunities/competition-facts';

const WINDOW = { after: '2026-11-27', through: '2028-05-27', as_of: '2026-11-27', months: 18 };
const row = (id: string) => ({
  contract_id: id, piid: id, incumbent_name: 'X', awarding_agency: 'VA', awarding_sub_agency: null, naics_code: '238220',
  period_of_performance_current_end: '2027-06-01', place_of_performance_state: 'DC', place_of_performance_city: 'Washington',
  total_obligation: 5, description: 'hvac', award_kind: 'standalone_contract', parent_vehicle_piid: null, parent_vehicle_id: null,
  competition_type: null, number_of_offers: null,
});
const RECORDS: Record<string, AwardCompetitionFields | null> = {
  A: { extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: '4' },
  B: { extent_competed: 'B', extent_competed_description: 'NOT AVAILABLE FOR COMPETITION', other_than_full_and_open_description: 'ONLY ONE SOURCE' },
  C: { extent_competed: 'A', number_of_offers_received: null },
  D: null, // USASpending miss
};
const lookup = vi.fn(async (id: string) => RECORDS[id] ?? null);
const opts = { vehicleLookup: async () => null, competition: { lookup } };

beforeEach(() => {
  lookup.mockClear();
  queryMock.mockReset();
});

describe('competition on expiring contracts', () => {
  it('ranks a backfilled 8(a) sole-source award first and matches it without a lookup', () => {
    const stored = competitionUpdateFor('Z', {
      award_id: 'Z', extent_competed_code: null, extent_competed: null,
      set_aside: '8(A) SOLE SOURCE', number_of_offers_received: null,
      fair_opportunity_limited_sources: null,
    }, '2020-01-15T00:00:00Z');
    expect(stored.competition_type).toBe('8(a) sole source');
    expect(orderLookupCandidates([row('A'), { ...row('Z'), ...stored }], [], 'not_competed')[0]).toBe('Z');
    expect(intentMatch(stored, { competition: 'not_competed' })).toBe('match');
  });
  it('attaches each award\'s competition; offers null = not reported; a miss is unknown', async () => {
    queryMock.mockResolvedValue({ contracts: ['A', 'B', 'C', 'D'].map(row), total: 4, count: 4, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220', state: 'DC' }, opts);
    const by = Object.fromEntries(r.contracts.map((c) => [c.contract_id, c.competition]));
    expect(by.A).toMatchObject({ class: 'competed', offers_received: 4 });
    expect(by.B).toMatchObject({ class: 'not_competed', sole_source_reason: 'ONLY ONE SOURCE' });
    expect(by.C).toMatchObject({ class: 'competed', offers_received: null });
    expect(by.D).toMatchObject({ class: 'unknown', offers_received: null });
    expect(r._meta.competition).toMatchObject({ source: 'usaspending_award', checked: 4, not_checked: 0, competed: 2, not_competed: 1, unknown: 1, offers_reported: 1, set_aside_reported: 0, from_parent_vehicle: 0 });
    expect(r._meta.competition!.coverage_line).toBe('Competition checked on 4 of 4 contracts; offers reported on 1, set-aside reported on 0.');
  });
  it('rows past the cap are NOT looked up: competition null + counted not_checked (never unknown/zero)', async () => {
    const ids = Array.from({ length: COMPETITION_LOOKUP_CAP + 3 }, (_, i) => `R${i}`);
    queryMock.mockResolvedValue({ contracts: ids.map(row), total: ids.length, count: ids.length, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220', limit: 60 }, opts);
    expect(lookup).toHaveBeenCalledTimes(COMPETITION_LOOKUP_CAP);
    // Equal set-aside and end date → the contract_id tie-break decides; exactly 3 rows are not checked.
    const unchecked = r.contracts.filter((c) => c.competition_status === 'not_checked');
    expect(unchecked).toHaveLength(3);
    for (const c of unchecked) expect(c.competition).toBeNull();
    expect(r._meta.competition!.coverage_line).toMatch(/3 not checked \(lookup cap\)/);
    expect(r._meta.competition).toMatchObject({ checked: COMPETITION_LOOKUP_CAP, not_checked: 3 });
  });
  it('off by default: no lookups, no competition fields (report/match callers unchanged)', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null });
    expect(lookup).not.toHaveBeenCalled();
    expect('competition' in r.contracts[0]).toBe(false);
    expect(r._meta.competition).toBeUndefined();
  });
});

describe('the stored row\'s empty competition columns are filled from the award record (prod Q2: SP470326C0003)', () => {
  // SP470326C0003 on USAspending: extent F (competed under SAP), 12 offers, SB set-aside - total. Q2 said "Not established"
  // because set_aside_type / number_of_offers stayed null on the row next to the filled competition object.
  const SP = { extent_competed: 'F', extent_competed_description: 'COMPETED UNDER SAP', number_of_offers_received: '12', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL' };
  it('fills set_aside_type, number_of_offers and competition_type with provenance; stored values are never overwritten', async () => {
    const stored = { ...row('SP'), set_aside_type: null, number_of_offers: null, competition_type: null };
    const kept = { ...row('KEEP'), set_aside_type: '8(a)' };
    queryMock.mockResolvedValue({ contracts: [stored, kept], total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async () => SP } });
    const sp = r.contracts.find((c) => c.contract_id === 'SP')!;
    expect(sp).toMatchObject({ set_aside_type: 'SB-Total', number_of_offers: 12, competition_type: 'COMPETED UNDER SAP', competition_fields_source: 'usaspending_award', competition_status: 'checked' });
    expect(sp.competition).toMatchObject({ class: 'competed', label: 'Competed · SB set-aside', offers_received: 12 });
    expect(r.contracts.find((c) => c.contract_id === 'KEEP')!.set_aside_type).toBe('8(a)');
    expect(r._meta.competition).toMatchObject({ offers_reported: 2, set_aside_reported: 2 });
  });
  it('an unknown record leaves the columns null ("not reported"), never 0', async () => {
    queryMock.mockResolvedValue({ contracts: [row('U')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async () => null } });
    expect(r.contracts[0].number_of_offers).toBeNull();
    expect(r.contracts[0].set_aside_type ?? null).toBeNull();
    expect(r.contracts[0].competition_fields_source).toBeNull();
  });
  it('an order whose own record is silent reads its parent vehicle (source usaspending_parent_idv)', async () => {
    const order = { ...row('ORD'), award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V1', parent_vehicle_id: 'CONT_IDV_V1' };
    queryMock.mockResolvedValue({ contracts: [order], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const lookup = async (id: string) => (id === 'CONT_IDV_V1' ? { extent_competed: 'A', number_of_offers_received: '7', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL' } : {});
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V1', ordering_end_date: null }) as never, competition: { lookup } });
    const o = [...r.contracts, ...r.expiring_orders_in_window].find((c) => c.contract_id === 'ORD')!;
    expect(o.competition).toMatchObject({ class: 'competed', source: 'usaspending_parent_idv', offers_received: 7 });
    expect(o.competition_fields_source).toBe('usaspending_parent_idv');
    expect(r._meta.competition!.from_parent_vehicle).toBe(1);
  });
  it('Q31: an order classed from its OWN record but missing its offer count gets the parent vehicle\'s count, labelled', async () => {
    const order = { ...row('ORD2'), award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V2', parent_vehicle_id: 'CONT_IDV_V2' };
    queryMock.mockResolvedValue({ contracts: [order], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    // W91YTZ25FA135 shape on USAspending: extent A, no offers on the order; the vehicle reports 2.
    const lookup = async (id: string) => (id === 'CONT_IDV_V2' ? { extent_competed: 'A', number_of_offers_received: '2' } : { extent_competed: 'A', place_of_performance_city: 'FORT MOORE', place_of_performance_state: 'GA' });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V2', ordering_end_date: null }) as never, competition: { lookup } });
    const o = r.expiring_orders_in_window.find((c) => c.contract_id === 'ORD2')!;
    expect(o.competition).toMatchObject({ class: 'competed', source: 'usaspending_award', offers_received: 2, offers_source: 'usaspending_parent_idv' });
    expect(o).toMatchObject({ number_of_offers: 2, number_of_offers_source: 'usaspending_parent_idv' });
    expect(o.competition!.award_record).toMatchObject({ place_of_performance_city: 'FORT MOORE' }); // the order's own place, not the vehicle's
    expect(r._meta.competition).toMatchObject({ from_parent_vehicle: 0, offers_from_parent_vehicle: 1, offers_reported: 1 });
    expect(r._meta.competition!.coverage_line).toMatch(/offers reported on 1 \(1 from the parent vehicle\)/);
  });
  it('a parent-substituted competition keeps the ORDER\'s own place and period', async () => {
    const order = { ...row('ORD3'), place_of_performance_city: null, place_of_performance_state: null, award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V3', parent_vehicle_id: 'CONT_IDV_V3' };
    queryMock.mockResolvedValue({ contracts: [order], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const lookup = async (id: string) => (id === 'CONT_IDV_V3'
      ? { extent_competed: 'A', number_of_offers_received: '5', place_of_performance_city: 'VEHICLE CITY', period_potential_end: '2035-01-01 00:00:00' }
      : { place_of_performance_city: 'ATHENS', place_of_performance_state: 'GA', period_current_end: '2027-02-28', period_potential_end: '2031-02-28 00:00:00' });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V3', ordering_end_date: null }) as never, competition: { lookup } });
    const o = r.expiring_orders_in_window.find((c) => c.contract_id === 'ORD3')!;
    expect(o.competition).toMatchObject({ source: 'usaspending_parent_idv', offers_received: 5 });
    expect(o).toMatchObject({ place_of_performance_city: 'ATHENS', place_of_performance_state: 'GA', place_of_performance_source: 'usaspending_award', period_of_performance_potential_end: '2031-02-28' });
  });
});

describe('place of performance and period ends from the award record (Q13/Q26 city, Q34 potential end)', () => {
  const REC = { extent_competed: 'A', place_of_performance_city: 'MARIETTA', place_of_performance_state: 'GA', period_current_end: '2027-02-28', period_potential_end: '2031-02-28 00:00:00' };
  it('fills an empty city/state from the award record, labelled; exposes current and potential end separately', async () => {
    const empty = { ...row('E'), place_of_performance_city: null, place_of_performance_state: null, period_of_performance_current_end: '2027-02-28' };
    queryMock.mockResolvedValue({ contracts: [empty], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async () => REC } });
    expect(r.contracts[0]).toMatchObject({
      place_of_performance_city: 'MARIETTA', place_of_performance_state: 'GA', place_of_performance_source: 'usaspending_award',
      period_of_performance_current_end: '2027-02-28', period_of_performance_current_end_record: '2027-02-28', period_of_performance_potential_end: '2031-02-28',
    });
  });
  it('a stored city is kept (source stored); an unreported one stays null; a row past the cap gets no dates', async () => {
    const stored = row('S'); // Washington, DC
    const none = { ...row('N'), place_of_performance_city: null, place_of_performance_state: null };
    queryMock.mockResolvedValue({ contracts: [stored, none], total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => (id === 'S' ? REC : { extent_competed: 'A' }) } });
    const by = Object.fromEntries(r.contracts.map((c) => [c.contract_id, c]));
    expect(by.S).toMatchObject({ place_of_performance_city: 'Washington', place_of_performance_state: 'DC', place_of_performance_source: 'stored', period_of_performance_potential_end: '2031-02-28' });
    expect(by.N).toMatchObject({ place_of_performance_city: null, place_of_performance_state: null, place_of_performance_source: null, period_of_performance_potential_end: null });
  });
  it('a parent-substituted competition never carries the PARENT\'s order-level fair opportunity', async () => {
    const order = { ...row('ORD4'), award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V4', parent_vehicle_id: 'CONT_IDV_V4' };
    queryMock.mockResolvedValue({ contracts: [order], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const lookup = async (id: string) => (id === 'CONT_IDV_V4' ? { extent_competed: 'A', number_of_offers_received: '4', fair_opportunity_limited_sources_description: 'URGENCY' } : {});
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V4', ordering_end_date: null }) as never, competition: { lookup } });
    const o = r.expiring_orders_in_window.find((c) => c.contract_id === 'ORD4')!;
    expect(o.competition).toMatchObject({ source: 'usaspending_parent_idv', order_fair_opportunity: null, order_competed_among_holders: null });
  });
  it('Q27: an order borrowing the parent\'s offer count also borrows its set-aside when the order has none, labelled', async () => {
    const order = { ...row('ORD5'), set_aside_type: null, award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V5', parent_vehicle_id: 'CONT_IDV_V5' };
    const ownSA = { ...row('ORD6'), set_aside_type: null, award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V5', parent_vehicle_id: 'CONT_IDV_V5' };
    queryMock.mockResolvedValue({ contracts: [order, ownSA], total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const lookup = async (id: string) => (id === 'CONT_IDV_V5'
      ? { extent_competed: 'A', number_of_offers_received: '2', type_set_aside_description: 'SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE' }
      : id === 'ORD6' ? { extent_competed: 'A', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL' } : { extent_competed: 'A' });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V5', ordering_end_date: null }) as never, competition: { lookup } });
    const by = Object.fromEntries(r.expiring_orders_in_window.map((c) => [c.contract_id, c]));
    expect(by.ORD5.competition).toMatchObject({ source: 'usaspending_award', offers_received: 2, offers_source: 'usaspending_parent_idv', set_aside_reported: 'SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE', set_aside_source: 'usaspending_parent_idv' });
    expect(by.ORD5).toMatchObject({ set_aside_type: 'SDVOSB', set_aside_type_source: 'usaspending_parent_idv', number_of_offers: 2 });
    // The order's OWN set-aside is never replaced by the vehicle's.
    expect(by.ORD6).toMatchObject({ set_aside_type: 'SB-Total', set_aside_type_source: 'usaspending_award' });
  });
  it('the row\'s awarding agency and incumbent reach the lookup (they confirm a raw-PIID resolution)', async () => {
    const seen: Array<[string, unknown]> = [];
    queryMock.mockResolvedValue({ contracts: [{ ...row('36C25726P0687'), awarding_agency: 'Department of Veterans Affairs', incumbent_name: 'ACME' }], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async (id: string, hint?: unknown) => { seen.push([id, hint]); return null; } } });
    expect(seen).toEqual([['36C25726P0687', { agency: 'Department of Veterans Affairs', recipient: 'ACME' }]]);
  });
});

describe('D1c: which rows get the capped lookup (order only; cap and budget unchanged)', () => {
  const r = (id: string, sa: string | null, end: string, v = 0) => ({ contract_id: id, set_aside_type: sa, period_of_performance_current_end: end, total_obligation: v });
  it('set-aside group first, then larger value, then sooner end, then contract_id', () => {
    const rows = [
      r('F1', 'Full & Open (no set-aside)', '2026-12-01', 9_000_000),
      r('U1', null, '2027-04-30', 8_000_000),
      r('S2', 'SDVOSB', '2027-09-29', 500_000),
      r('S1', 'SDVOSB', '2027-04-30', 200_000),
      r('W1', 'WOSB', '2026-12-15', 200_000),
      r('S0', 'SDVOSB', '2027-04-30', 200_000),
    ];
    // Eligible SDVOSB: the SDVOSB group by value desc, then end, then id; then everyone else by value.
    expect(orderLookupCandidates(rows, ['SDVOSB'])).toEqual(['S2', 'S0', 'S1', 'F1', 'U1', 'W1']);
    // No eligible list: any small-business set-aside is the group; unknown and full & open are not.
    expect(orderLookupCandidates(rows)).toEqual(['S2', 'W1', 'S0', 'S1', 'F1', 'U1']);
  });
  it('is deterministic regardless of input order, and de-duplicates ids', () => {
    const rows = [r('B', null, '2027-01-01'), r('A', null, '2027-01-01'), r('A', null, '2027-01-01')];
    expect(orderLookupCandidates(rows)).toEqual(['A', 'B']);
    expect(orderLookupCandidates([...rows].reverse())).toEqual(['A', 'B']);
  });
  it('a national search: later-ending set-aside rows are looked up ahead of earlier full-and-open ones; cap unchanged', async () => {
    const early = Array.from({ length: COMPETITION_LOOKUP_CAP }, (_, i) => ({ ...row(`F${String(i).padStart(2, '0')}`), set_aside_type: 'Full & Open (no set-aside)', period_of_performance_current_end: '2026-12-01' }));
    const late = { ...row('36C24823P1069'), set_aside_type: 'SDVOSB', period_of_performance_current_end: '2027-04-30' };
    queryMock.mockResolvedValue({ contracts: [...early, late], total: 51, count: 51, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const seen: string[] = [];
    const res = await expiringContracts({ naics: '238220', eligible_set_asides: ['SDVOSB'], limit: 60 }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => { seen.push(id); return { extent_competed: 'A' }; } } });
    expect(seen).toHaveLength(COMPETITION_LOOKUP_CAP);
    expect(seen[0]).toBe('36C24823P1069');
    expect(res.contracts.find((c) => c.contract_id === '36C24823P1069')!.competition_status).toBe('checked');
    expect(res.contracts.map((c) => c.contract_id)).toEqual([...early.map((c) => c.contract_id), '36C24823P1069']); // returned order unchanged
  });
});


describe('search depth: lookups go to the top of the full-set ranking (2026-11-29)', () => {
  it('asks the query to rank the whole set when competition is on, and not when it is off', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '238220' }, opts);
    expect(queryMock.mock.calls[0][0].competitionPool).toMatchObject({ top: COMPETITION_LOOKUP_CAP });
    await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null });
    expect(queryMock.mock.calls[1][0].competitionPool).toBeUndefined();
  });
  it('the pool\'s top ids get the lookups, lead the list in rank order, and the line says what was ranked', async () => {
    const page = ['E1', 'E2', 'E3'].map((id) => row(id));
    const deep = [{ ...row('DEEP2'), set_aside_type: 'SDVOSB' }, { ...row('DEEP1'), set_aside_type: 'SDVOSB' }];
    queryMock.mockResolvedValue({
      contracts: [...page, ...deep], total: 1240, count: 1240, duplicates_collapsed: 0, degraded: false, window: WINDOW,
      pool: { ranked: 1240, top_ids: ['DEEP1', 'DEEP2', 'E2'], truncated: false, degraded: false },
    });
    const seen: string[] = [];
    const res = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => { seen.push(id); return { extent_competed: 'A', number_of_offers_received: '1' }; } } });
    expect(seen.sort()).toEqual(['DEEP1', 'DEEP2', 'E2']);
    expect(res.contracts.map((c) => c.contract_id)).toEqual(['DEEP1', 'DEEP2', 'E2', 'E1', 'E3']);
    expect(res.contracts.find((c) => c.contract_id === 'E1')!.competition_status).toBe('not_checked');
    expect(res._meta.competition).toMatchObject({ ranked_from: 'all_matching', ranked: 1240, looked_up: 3 });
    expect(res._meta.competition!.coverage_line).toBe('Ranked 1240 matching contracts on stored signals (set-aside fit, recorded offers, value, end date); looked up the top 3. Competition checked on 3 of 5 contracts; offers reported on 3, set-aside reported on 0; 2 not checked (lookup cap).');
  });
  it('a degraded pool falls back to ranking the listed rows, and says so', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A'), row('B')], total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW, pool: { ranked: 0, top_ids: [], truncated: false, degraded: true } });
    const res = await expiringContracts({ naics: '238220' }, opts);
    expect(res._meta.competition).toMatchObject({ ranked_from: 'returned_rows', ranked: 2, looked_up: 2 });
    expect(res._meta.competition!.coverage_line).toMatch(/^Competition checked on 2 of 2 contracts/);
  });
  it('a truncated ranking says more matched', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A')], total: 30000, count: 30000, duplicates_collapsed: 0, degraded: false, window: WINDOW, pool: { ranked: 20000, top_ids: ['A'], truncated: true, degraded: false } });
    const res = await expiringContracts({ naics: '238220' }, opts);
    expect(res._meta.competition).toMatchObject({ ranking_truncated: true });
    expect(res._meta.competition!.coverage_line).toMatch(/^Ranked 20000 \(the first, by contract id; more matched\) matching contracts/);
  });
  it('stored offers rank 1-2 offers first; null (not reported) is never read as low', () => {
    const r = (id: string, offers: number | null, v = 5) => ({ contract_id: id, set_aside_type: 'SDVOSB', period_of_performance_current_end: '2027-01-01', total_obligation: v, number_of_offers: offers });
    expect(orderLookupCandidates([r('NULL', null, 999), r('FIVE', 5, 999), r('ONE', 1), r('TWO', 2, 6)])).toEqual(['TWO', 'ONE', 'NULL', 'FIVE']);
  });
});

describe('intent arguments: max_offers / competition (2026-11-29)', () => {
  it('intentMatch: matches only on known facts; not reported is unknown, never low', () => {
    expect(intentMatch({ number_of_offers: 2 }, { max_offers: 2 })).toBe('match');
    expect(intentMatch({ number_of_offers: 3 }, { max_offers: 2 })).toBe('no_match');
    expect(intentMatch({ number_of_offers: null }, { max_offers: 2 })).toBe('unknown');
    expect(intentMatch({ competition: { class: 'not_competed' } }, { competition: 'not_competed' })).toBe('match');
    expect(intentMatch({ competition: { class: 'competed' } }, { competition: 'not_competed' })).toBe('no_match');
    expect(intentMatch({ competition_type: 'NOT COMPETED' }, { competition: 'not_competed' })).toBe('match');
    expect(intentMatch({ competition: { class: 'unknown' } }, { competition: 'not_competed' })).toBe('unknown');
    // Both: either matches.
    expect(intentMatch({ number_of_offers: 1, competition: { class: 'competed' } }, { max_offers: 1, competition: 'not_competed' })).toBe('match');
  });
  it('max_offers keeps 1..N and counts what was left out and why; the line says so', async () => {
    // A: 4 offers (no match), B: not competed with no offers (unknown for offers), C: offers null (not reported), D: miss (unknown)
    const R2: Record<string, AwardCompetitionFields | null> = { ...RECORDS, E: { extent_competed: 'A', number_of_offers_received: '2' } };
    queryMock.mockResolvedValue({ contracts: ['A', 'B', 'C', 'D', 'E'].map(row), total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts({ naics: '238220', max_offers: 2 }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => R2[id] ?? null } });
    expect(res.contracts.map((c) => c.contract_id)).toEqual(['E']);
    expect(res._meta.count).toBe(1);
    expect(res._meta.applied_filters.max_offers).toBe(2);
    expect(res._meta.competition!.intent).toMatchObject({ max_offers: 2, matched: 1, no_match: 1, not_reported: 3, not_checked: 0 });
    expect(res._meta.competition!.coverage_line).toMatch(/Kept only contracts recorded as 2 or fewer offers: 1 matched; 1 did not; 3 looked up with no offer count or class reported and 0 not looked up were left out \(never counted as low competition\)\.$/);
  });
  it('competition=not_competed keeps not-competed awards only', async () => {
    queryMock.mockResolvedValue({ contracts: ['A', 'B', 'C'].map(row), total: 3, count: 3, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts({ naics: '238220', competition: 'not_competed' }, opts);
    expect(res.contracts.map((c) => c.contract_id)).toEqual(['B']);
    expect(res._meta.competition!.intent).toMatchObject({ competition: 'not_competed', matched: 1, no_match: 2 });
  });
  it('an intent turns the lookups on even when the caller did not (stdio server), and ranks by that intent', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '238220', max_offers: 2 }, { vehicleLookup: async () => null });
    expect(queryMock.mock.calls[0][0].competitionPool).toBeDefined();
    const rank = queryMock.mock.calls[0][0].competitionPool.rank as (rows: unknown[]) => string[];
    const r = (id: string, sa: string | null, offers: number | null, v: number, ct: string | null = null) => ({ contract_id: id, set_aside_type: sa, period_of_performance_current_end: '2027-01-01', total_obligation: v, potential_total_value: null, number_of_offers: offers, competition_type: ct });
    // With the offers intent a full-and-open 1-offer row beats a set-aside row with no recorded offers.
    expect(rank([r('SA', 'SDVOSB', null, 9), r('FO1', 'Full & Open', 1, 1)])).toEqual(['FO1', 'SA']);
    expect(orderLookupCandidates([r('SA', 'SDVOSB', null, 9), r('NC', 'Full & Open', null, 1, 'NOT COMPETED')], null, 'not_competed')).toEqual(['NC', 'SA']);
    expect(orderLookupCandidates([r('SA', 'SDVOSB', null, 9), r('NC', 'Full & Open', null, 1, 'NOT COMPETED')])).toEqual(['SA', 'NC']); // no intent: unchanged
  });
  it('an out-of-range max_offers is ignored and reported, never silently applied', async () => {
    queryMock.mockResolvedValue({ contracts: [row('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts({ naics: '238220', max_offers: 50 }, opts);
    expect(res._meta.ignored_args).toEqual(expect.arrayContaining([expect.objectContaining({ arg: 'max_offers', reason: 'invalid_value' })]));
    expect(res._meta.competition!.intent).toBeUndefined();
  });
});

describe('eligible_set_asides post-enrichment enforcement (Step 44 unseen-12 AP-H1 regression)', () => {
  it('matchesEligibleSetAsides is tri-state: null on unknown, true on compatible, false on confirmed incompatible', () => {
    const elig = ['WOSB', 'EDWOSB', 'SB-Total', 'Full & Open'];
    expect(matchesEligibleSetAsides({ set_aside_type: null }, elig)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: '' }, elig)).toBeNull();
    expect(matchesEligibleSetAsides({ set_aside_type: 'Full & Open (no set-aside)' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'WOSB' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'SB-Total' }, elig)).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: 'BUY INDIAN' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(a) Sole Source' }, elig)).toBe(false);
    expect(matchesEligibleSetAsides({ set_aside_type: '8(a) Sole Source' }, ['8(a)'])).toBe(true);
    expect(matchesEligibleSetAsides({ set_aside_type: 'Full & Open (no set-aside)' }, ['WOSB'])).toBe(false);
  });

  it('drops stored-null rows that resolve to ISBEE/Buy Indian after live lookup, while keeping compatible and unknown rows', async () => {
    const liveRecords: Record<string, AwardCompetitionFields | null> = {
      ISBEE: { extent_competed: 'A', number_of_offers_received: '12', type_set_aside_description: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE' },
      BUYIND: { extent_competed: 'F', number_of_offers_received: '3', type_set_aside_description: 'BUY INDIAN' },
      OPEN: { extent_competed: 'A', number_of_offers_received: '5', type_set_aside_description: 'NO SET ASIDE USED.' },
      WOSB1: { extent_competed: 'A', number_of_offers_received: '4', type_set_aside_description: 'WOMEN-OWNED SMALL BUSINESS' },
      UNK: null, // lookup miss — unknown != ineligible
    };
    queryMock.mockResolvedValue({
      contracts: ['ISBEE', 'BUYIND', 'OPEN', 'WOSB1', 'UNK'].map((id) => ({ ...row(id), set_aside_type: null })),
      total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW,
    });
    const res = await expiringContracts(
      { naics: '561320', state: 'NM', agency: 'Indian Health Service', eligible_set_asides: ['WOSB', 'EDWOSB', 'SB-Total', 'Full & Open'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => liveRecords[id] ?? null } },
    );
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['OPEN', 'UNK', 'WOSB1']);
    expect(res._meta.count).toBe(3);
    expect(res._meta.competition).toMatchObject({ set_aside_filter_excluded: 2, set_aside_filter_unknown: 1 });
    expect(res._meta.competition!.coverage_line).toMatch(/2 excluded as incompatible set-asides after lookup; 1 kept with set-aside not established/);
  });

  it('counts set_aside_filter_unknown over FINAL returned rows after max_offers trimming, and ignores whitespace-only eligible_set_asides', async () => {
    const liveRecords: Record<string, AwardCompetitionFields | null> = {
      ISBEE: { extent_competed: 'A', number_of_offers_received: '1', type_set_aside_description: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE' },
      UNK: { extent_competed: 'A', number_of_offers_received: null, type_set_aside_description: null },
    };
    queryMock.mockResolvedValue({
      contracts: ['ISBEE', 'UNK'].map((id) => ({ ...row(id), set_aside_type: null })),
      total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW,
    });
    const res = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['WOSB'], max_offers: 2 },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => liveRecords[id] ?? null } },
    );
    // UNK was dropped by max_offers=2, so 0 rows were kept with unknown set-aside.
    expect(res.contracts).toEqual([]);
    expect(res._meta.competition).toMatchObject({ set_aside_filter_excluded: 1, set_aside_filter_unknown: 0 });
    expect(res._meta.competition!.coverage_line).toMatch(/1 excluded as incompatible set-asides after lookup; 0 kept with set-aside not established/);

    const ws = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['  '] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => liveRecords[id] ?? null } },
    );
    expect(ws._meta.competition!.set_aside_filter_excluded).toBeUndefined();
    expect(ws._meta.competition!.set_aside_filter_unknown).toBeUndefined();
  });
});
