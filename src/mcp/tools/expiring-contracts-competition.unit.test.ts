import { competitionUpdateFor } from '@/lib/recompete/competition-backfill';
/**
 * get_expiring_contracts: each returned award carries how it was competed, from its own record. The row columns
 * competition_type / number_of_offers are 0% filled by the sync (15/15 VA HVAC rows empty, 2026-11-27).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));
// The DEFAULT competition lookup (used when an intent turns the lookups on and the caller passed none) calls
// USASpending. Stub only that function, so the "intent turns the lookups on" test exercises the default path without
// a real network call (it tripped tests/setup/no-network.ts as an unhandled error on main and blocked the gate).
vi.mock('@/lib/opportunities/competition-facts', async (orig) => ({
  ...(await orig<typeof import('@/lib/opportunities/competition-facts')>()),
  usaspendingCompetitionLookup: vi.fn(async () => null),
}));

import { expiringContracts, COMPETITION_LOOKUP_CAP, orderLookupCandidates, intentMatch, setAsideAllowed } from './expiring-contracts';
import { setAsideLabelFromRecord, type AwardCompetitionFields } from '@/lib/opportunities/competition-facts';
import { annotateResultContract } from '@/lib/mcp/result-contract';
import { toolParameters } from '@/lib/mcp/tool-registry';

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
  it('a ceiling hidden as not established is filled from the award record, labelled (FA857125P0025 side-by-side miss, 2026-12-22)', async () => {
    // The stored row copies the obligation into potential_total_value, so annotate.ts hides it (null, not_established);
    // the award record read for this row reports base + all options = $299,250.
    const hidden = { ...row('FA857125P0025'), total_obligation: 119700, potential_total_value: null, ceiling_basis: 'not_established' as const };
    queryMock.mockResolvedValue({ contracts: [hidden], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async () => ({ ...REC, base_and_all_options: 299250 }) } });
    expect(r.contracts[0]).toMatchObject({ potential_total_value: 299250, ceiling_basis: 'award_record', total_obligation: 119700 });
  });
  it('a source-reported ceiling is kept; a record without a ceiling leaves an unknown ceiling unknown', async () => {
    const reported = { ...row('R'), total_obligation: 100, potential_total_value: 500, ceiling_basis: 'source_reported' as const };
    const unknown = { ...row('U'), total_obligation: 100, potential_total_value: null, ceiling_basis: 'not_established' as const };
    queryMock.mockResolvedValue({ contracts: [reported, unknown], total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => (id === 'R' ? { ...REC, base_and_all_options: 900 } : REC) } });
    const by = Object.fromEntries(r.contracts.map((c) => [c.contract_id, c]));
    expect(by.R).toMatchObject({ potential_total_value: 500, ceiling_basis: 'source_reported' });
    expect(by.U).toMatchObject({ potential_total_value: null, ceiling_basis: 'not_established' });
  });
  it('an order never takes its parent vehicle\'s ceiling', async () => {
    const order = { ...row('ORD9'), total_obligation: 100, potential_total_value: null, ceiling_basis: 'not_established' as const, award_kind: 'order_under_vehicle', parent_vehicle_piid: 'V9', parent_vehicle_id: 'CONT_IDV_V9' };
    queryMock.mockResolvedValue({ contracts: [order], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const lookup = async (id: string) => (id === 'CONT_IDV_V9' ? { extent_competed: 'A', number_of_offers_received: '4', base_and_all_options: 95_000_000 } : { place_of_performance_city: 'ATHENS' });
    const r = await expiringContracts({ naics: '238220' }, { vehicleLookup: async () => ({ id: 'CONT_IDV_V9', ordering_end_date: null }) as never, competition: { lookup } });
    const o = r.expiring_orders_in_window.find((c) => c.contract_id === 'ORD9')!;
    expect(o.competition).toMatchObject({ source: 'usaspending_parent_idv' });
    expect(o).toMatchObject({ potential_total_value: null, ceiling_basis: 'not_established' });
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

describe('eligible_set_asides after the award-record lookup (unseen AP-H1, 2026-12-21)', () => {
  // A WOSB asked about IHS staffing in New Mexico; get_expiring_contracts was called with the small-business set and
  // 9 of 25 returned rows were Buy Indian / ISBEE set-asides: their stored set-aside was blank (kept as unknown) and
  // the award record read afterwards named a program the customer cannot bid.
  const ISBEE = { extent_competed: 'A', type_set_aside_description: 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)' };
  const BUY_INDIAN = { extent_competed: 'A', type_set_aside_description: 'BUY INDIAN SET ASIDE' };
  const WOSB = { extent_competed: 'A', type_set_aside_description: 'WOMEN OWNED SMALL BUSINESS' };
  const SB = { extent_competed: 'A', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL' };
  const REC: Record<string, AwardCompetitionFields | null> = { I1: ISBEE, I2: BUY_INDIAN, W: WOSB, S: SB, U: null };
  const blank = (id: string) => ({ ...row(id), set_aside_type: null });

  it('a looked-up set-aside outside the named set leaves the row out and is counted; unknown and named ones stay', async () => {
    queryMock.mockResolvedValue({ contracts: ['I1', 'I2', 'W', 'S', 'U'].map(blank), total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['SB-Total', '8(a)', 'SDVOSB', 'WOSB', 'HUBZone'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => REC[id] ?? null } },
    );
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['S', 'U', 'W']);
    expect(res._meta.competition!.eligibility).toMatchObject({
      removed_after_lookup: 2,
      by_set_aside: { 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)': 1, 'BUY INDIAN SET ASIDE': 1 },
    });
    // Coverage counts are over every candidate looked up (the 2 left out included), so they agree with removed_after_lookup.
    expect(res._meta.competition).toMatchObject({ checked: 5, not_checked: 0, set_aside_reported: 4, ranked: 5, looked_up: 5 });
    expect(res._meta.competition!.coverage_line).toBe(
      'Competition checked on 5 of 5 contracts; offers reported on 0, set-aside reported on 4.'
      + ' Left out 2 contracts whose award record shows a set-aside outside SB-Total, 8(a), SDVOSB, WOSB, HUBZone'
      + ' (INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE): 1; BUY INDIAN SET ASIDE: 1); their stored set-aside was blank.',
    );
  });

  const IEE = { extent_competed: 'A', type_set_aside_description: 'INDIAN ECONOMIC ENTERPRISE (IEE)' };
  const INDIAN_ROWS: Record<string, AwardCompetitionFields | null> = { I1: ISBEE, I2: BUY_INDIAN, I3: IEE, W: WOSB, S: SB };

  it('an Indian-SB bidder keeps ISBEE / IEE / Buy Indian rows (Codex P2, PR #3618)', async () => {
    queryMock.mockResolvedValue({ contracts: ['I1', 'I2', 'I3', 'W', 'S'].map(blank), total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['Indian-SB'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => INDIAN_ROWS[id] ?? null } },
    );
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['I1', 'I2', 'I3']);
    expect(res._meta.competition!.eligibility).toMatchObject({ removed_after_lookup: 2, by_set_aside: { WOSB: 1, 'SB-Total': 1 } });
  });

  it('a non-Indian-owned bidder still drops ISBEE / IEE / Buy Indian rows and counts them', async () => {
    queryMock.mockResolvedValue({ contracts: ['I1', 'I2', 'I3', 'W', 'S'].map(blank), total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['WOSB', 'SB-Total'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => INDIAN_ROWS[id] ?? null } },
    );
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['S', 'W']);
    expect(res._meta.competition!.eligibility).toMatchObject({
      removed_after_lookup: 3,
      by_set_aside: { 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)': 1, 'BUY INDIAN SET ASIDE': 1, 'INDIAN ECONOMIC ENTERPRISE (IEE)': 1 },
    });
  });

  it('setAsideAllowed: Indian program descriptions match Indian-SB only', () => {
    for (const d of ['INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', 'Indian Economic Enterprise (IEE)', 'BUY INDIAN SET ASIDE', 'ISBEE']) {
      expect(setAsideAllowed(d, ['Indian-SB'])).toBe(true);
      expect(setAsideAllowed(d, ['indian-sb', 'WOSB'])).toBe(true);
      expect(setAsideAllowed(d, ['WOSB', 'SB-Total', '8(a)'])).toBe(false);
    }
    expect(setAsideAllowed('WOMEN OWNED SMALL BUSINESS', ['Indian-SB'])).toBe(false);
  });

  it('without eligible_set_asides nothing is left out', async () => {
    queryMock.mockResolvedValue({ contracts: ['I1', 'W'].map(blank), total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts({ naics: '561320' }, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => REC[id] ?? null } });
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['I1', 'W']);
    expect(res._meta.competition!.eligibility).toBeUndefined();
  });

  it('a stored set-aside is never re-judged here (the query already filtered it), even when the record disagrees', async () => {
    // Stored 'SB-Partial' is outside ['8(a)'] on its face, and the looked-up record names a different program too: the row
    // stays because the stored value is the query's decision, not this filter's.
    queryMock.mockResolvedValue({ contracts: [{ ...row('K'), set_aside_type: 'SB-Partial' }], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts({ naics: '561320', eligible_set_asides: ['8(a)'] }, { vehicleLookup: async () => null, competition: { lookup: async () => ISBEE } });
    expect(res.contracts.map((c) => c.contract_id)).toEqual(['K']);
    expect(res.contracts[0].set_aside_type_source).toBe('stored');
    expect(res._meta.competition!.eligibility).toBeUndefined();
  });

  it('setAsideAllowed: exact codes, 8(a) sole source is 8(a), Full & Open spellings, unknown always allowed', () => {
    expect(setAsideAllowed('WOSB', ['wosb'])).toBe(true);
    expect(setAsideAllowed('8(a) Sole Source', ['8(a)'])).toBe(true);
    expect(setAsideAllowed('Full & Open (no set-aside)', ['Full & Open'])).toBe(true);
    expect(setAsideAllowed('Full & Open (no set-aside)', ['SB-Total'])).toBe(false);
    expect(setAsideAllowed('BUY INDIAN SET ASIDE', ['SB-Total', 'WOSB'])).toBe(false);
    expect(setAsideAllowed(null, ['WOSB'])).toBe(true);
    expect(setAsideAllowed('HUBZone', [])).toBe(true);
  });
  it('orders (own lookup and parent-vehicle lookup) are pruned with their vehicle; a kept order keeps its vehicle', async () => {
    const ord = (id: string, parent: string) => ({ ...blank(id), award_kind: 'order_under_vehicle', parent_vehicle_piid: parent, parent_vehicle_id: `CONT_IDV_${parent}` });
    queryMock.mockResolvedValue({ contracts: [ord('OWN', 'V1'), ord('VIA', 'V2'), ord('OK', 'V3')], total: 3, count: 3, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    // OWN: its own record names ISBEE. VIA: its own record is silent, so the parent vehicle's record (ISBEE) is read.
    // OK: its own record is a WOSB set-aside.
    const records: Record<string, AwardCompetitionFields | Record<string, never>> = {
      OWN: ISBEE, VIA: {}, CONT_IDV_V2: ISBEE, OK: WOSB,
    };
    const res = await expiringContracts(
      { naics: '561320', eligible_set_asides: ['WOSB'] },
      { vehicleLookup: async (id: string) => ({ id, ordering_end_date: null }) as never, competition: { lookup: async (id: string) => (records[id] ?? {}) as AwardCompetitionFields } },
    );
    expect(res.expiring_orders_in_window.map((o) => o.contract_id)).toEqual(['OK']);
    expect(res.vehicles.map((v) => v.orders.map((o) => o.contract_id))).toEqual([['OK']]);
    expect(res.contracts).toEqual([]);
    expect(res._meta.competition!.eligibility).toMatchObject({
      removed_after_lookup: 2,
      by_set_aside: { 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)': 2 },
    });
    expect(res._meta.competition!.from_parent_vehicle).toBeGreaterThanOrEqual(1);
  });

  it('rows past the lookup cap stay (set-aside not established is never ineligible) and are counted not_checked', async () => {
    const ids = Array.from({ length: COMPETITION_LOOKUP_CAP + 3 }, (_, i) => `R${String(i).padStart(3, '0')}`);
    queryMock.mockResolvedValue({ contracts: ids.map(blank), total: ids.length, count: ids.length, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts(
      { naics: '561320', limit: 60, eligible_set_asides: ['WOSB'] },
      { vehicleLookup: async () => null, competition: { lookup: async () => ISBEE } },
    );
    expect(res.contracts).toHaveLength(3);
    for (const c of res.contracts) expect(c.competition_status).toBe('not_checked');
    expect(res._meta.competition!.eligibility).toMatchObject({ removed_after_lookup: COMPETITION_LOOKUP_CAP });
    expect(res._meta.competition).toMatchObject({ checked: COMPETITION_LOOKUP_CAP, not_checked: 3, looked_up: COMPETITION_LOOKUP_CAP });
    expect(res._meta.competition!.coverage_line).toMatch(/3 not checked \(lookup cap\)/);
  });

  it('eligible_set_asides with max_offers: eligibility prunes first, the intent tally covers the rest, coverage agrees with both', async () => {
    const rec = (desc: string, offers: string) => ({ extent_competed: 'A', number_of_offers_received: offers, type_set_aside_description: desc });
    const R: Record<string, AwardCompetitionFields> = {
      I1: rec('INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', '1'),
      W1: rec('WOMEN OWNED SMALL BUSINESS', '1'),
      W5: rec('WOMEN OWNED SMALL BUSINESS', '5'),
      S2: rec('SMALL BUSINESS SET ASIDE - TOTAL', '2'),
    };
    queryMock.mockResolvedValue({ contracts: ['I1', 'W1', 'W5', 'S2'].map(blank), total: 4, count: 4, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const res = await expiringContracts(
      { naics: '561320', max_offers: 2, eligible_set_asides: ['WOSB', 'SB-Total'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => R[id] ?? null } },
    );
    expect(res.contracts.map((c) => c.contract_id).sort()).toEqual(['S2', 'W1']);
    const comp = res._meta.competition!;
    expect(comp.eligibility).toMatchObject({ removed_after_lookup: 1, by_set_aside: { 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)': 1 } });
    expect(comp.intent).toMatchObject({ matched: 2, no_match: 1, not_reported: 0, not_checked: 0 });
    expect(comp).toMatchObject({ checked: 4, not_checked: 0, offers_reported: 4, set_aside_reported: 4, ranked: 4, looked_up: 4 });
    const line = comp.coverage_line;
    expect(line.indexOf('Left out 1 contract whose award record')).toBeGreaterThan(-1);
    expect(line.indexOf('Left out 1 contract whose award record')).toBeLessThan(line.indexOf('Kept only contracts recorded as 2 or fewer offers'));
  });

  describe('every candidate left out by eligibility', () => {
    const only = (ids: string[], total: number) => queryMock.mockResolvedValue({ contracts: ids.map(blank), total, count: total, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const call = () => expiringContracts(
      { naics: '561320', limit: 2, eligible_set_asides: ['WOSB'] },
      { vehicleLookup: async () => null, competition: { lookup: async (id: string) => REC[id] ?? null } },
    );

    it('last page: grounded false, nothing returned, the removal is counted and the coverage line says so', async () => {
      only(['I1', 'I2'], 2);
      const res = await call();
      expect(res.contracts).toEqual([]);
      expect(res._meta.grounded).toBe(false);
      expect(res._meta.page).toMatchObject({ has_more: false });
      expect(res._meta.competition).toMatchObject({ checked: 2, not_checked: 0, set_aside_reported: 2, ranked: 2, looked_up: 2 });
      expect(res._meta.competition!.eligibility).toMatchObject({ removed_after_lookup: 2 });
      expect(res._meta.competition!.coverage_line).toBe(
        'Competition checked on 2 of 2 contracts; offers reported on 0, set-aside reported on 2.'
        + ' Left out 2 contracts whose award record shows a set-aside outside WOSB'
        + ' (INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE): 1; BUY INDIAN SET ASIDE: 1); their stored set-aside was blank.',
      );
    });

    it('more pages remain: the empty page is partial with a next offset, never none_found (through annotateResultContract)', async () => {
      only(['I1', 'I2'], 50);
      const res = await call();
      expect(res.contracts).toEqual([]);
      expect(res._meta.grounded).toBe(false);
      expect(res._meta.page).toMatchObject({ has_more: true, next_offset: 2 });
      expect(res._meta.incomplete_reason).toMatch(/call again with offset=2/);
      annotateResultContract(res, { naics: '561320', limit: 2, eligible_set_asides: ['WOSB'] }, toolParameters('get_expiring_contracts'));
      expect(res._meta.result_state).toBe('partial');
    });

    it('a LATER last page emptied by eligibility (offset > 0, has_more false, total > 0): partial, never none_found (through annotateResultContract)', async () => {
      only(['I1', 'I2'], 4);
      const args = { naics: '561320', months_min: 0, limit: 2, offset: 2, eligible_set_asides: ['WOSB'] };
      vi.stubEnv('MCP_ENABLE_AI_HINT', 'true');
      const res = await expiringContracts(args, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => REC[id] ?? null } });
      vi.unstubAllEnvs();
      expect(res.contracts).toEqual([]);
      expect(res._meta.grounded).toBe(false);
      expect(res._meta.page).toMatchObject({ offset: 2, has_more: false, total: 4 });
      expect(res._meta.incomplete_reason).toBeUndefined();
      annotateResultContract(res, args, toolParameters('get_expiring_contracts'));
      expect(res._meta.result_state).toBe('partial');
      expect(res._meta.result_state).not.toBe('none_found');
      expect(res._ai_hint?.summary).toMatch(/last page/i);
      expect(res._ai_hint?.summary).toMatch(/not a verified zero/i);
    });

    it('the same empty page at offset 0 stays a verified zero (the whole query matched nothing eligible)', async () => {
      only(['I1', 'I2'], 2);
      const args = { naics: '561320', months_min: 0, limit: 2, eligible_set_asides: ['WOSB'] };
      const res = await expiringContracts(args, { vehicleLookup: async () => null, competition: { lookup: async (id: string) => REC[id] ?? null } });
      annotateResultContract(res, args, toolParameters('get_expiring_contracts'));
      expect(res._meta.result_state).not.toBe('partial');
    });
  });
});

describe('real USASpending set-aside strings are allowed by their canonical eligible_set_asides code (Review B P1, PR #3618)', () => {
  // Every distinct set-aside string in scripts/record-errors-eval/*.json, with the label the record read produces and the
  // canonical code a bidder names in eligible_set_asides. An unlisted string fails the coverage test below.
  const TABLE: Array<[raw: string, label: string, code: string, notCode: string]> = [
    ['NO SET ASIDE USED.', 'Full & Open (no set-aside)', 'Full & Open', 'SB-Total'],
    ['SMALL BUSINESS SET ASIDE - TOTAL', 'SB-Total', 'SB-Total', 'WOSB'],
    ['RESERVED FOR SMALL BUSINESS', 'SB-Total', 'SB-Total', 'WOSB'],
    ['SMALL BUSINESS SET ASIDE - PARTIAL', 'SB-Partial', 'SB-Partial', 'SB-Total'],
    ['SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE', 'SDVOSB', 'SDVOSB', 'VOSB'],
    ['SDVOSB SOLE SOURCE', 'SDVOSB', 'SDVOSB', 'WOSB'],
    ['8(A) SOLE SOURCE', '8(a) Sole Source', '8(a)', 'SB-Total'],
    ['WOMEN OWNED SMALL BUSINESS SOLE SOURCE', 'WOSB', 'WOSB', 'EDWOSB'],
    ['HUBZONE SOLE SOURCE', 'HUBZone', 'HUBZone', 'SB-Total'],
    ['INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE', 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE', 'Indian-SB', 'WOSB'],
    // Not in the fixtures, but the same canonical vocabulary (scripts/enrich-recompete-setaside.ts).
    ['ECONOMICALLY DISADVANTAGED WOMEN OWNED SMALL BUSINESS', 'EDWOSB', 'EDWOSB', 'WOSB'],
    ['EDWOSB SOLE SOURCE', 'EDWOSB', 'EDWOSB', 'WOSB'],
    ['WOSB SET-ASIDE', 'WOSB', 'WOSB', 'EDWOSB'],
    ['VETERAN OWNED SMALL BUSINESS SET-ASIDE', 'VOSB', 'VOSB', 'SDVOSB'],
    ['VOSB SOLE SOURCE', 'VOSB', 'VOSB', 'SDVOSB'],
    ['BUY INDIAN SET ASIDE', 'BUY INDIAN SET ASIDE', 'Indian-SB', 'SB-Total'],
    ['INDIAN ECONOMIC ENTERPRISE (IEE)', 'INDIAN ECONOMIC ENTERPRISE (IEE)', 'Indian-SB', 'SB-Total'],
    ['INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', 'INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', 'Indian-SB', 'SB-Total'],
  ];

  it.each(TABLE)('%s -> %s; allowed for %s, not for %s', (raw, label, code, notCode) => {
    expect(setAsideLabelFromRecord(raw)).toBe(label);
    expect(setAsideAllowed(label, [code])).toBe(true);
    expect(setAsideAllowed(label, [code.toLowerCase(), 'Other'])).toBe(true);
    expect(setAsideAllowed(label, [notCode])).toBe(false);
  });

  it('the table covers every distinct set-aside string in scripts/record-errors-eval/*.json', () => {
    const dir = join(process.cwd(), 'scripts/record-errors-eval');
    const seen = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/"set_aside"\s*:\s*"([^"]*)"/g)) seen.add(m[1]);
    }
    expect(seen.size).toBeGreaterThan(0);
    const covered = new Set(TABLE.map(([raw]) => raw));
    expect([...seen].filter((raw) => !covered.has(raw))).toEqual([]);
  });

  it('Full & Open: "unrestricted" counts on both sides', () => {
    expect(setAsideAllowed('Unrestricted', ['Full & Open'])).toBe(true);
    expect(setAsideAllowed('Full & Open (no set-aside)', ['Unrestricted'])).toBe(true);
    expect(setAsideAllowed('Unrestricted', ['unrestricted'])).toBe(true);
    expect(setAsideAllowed('Unrestricted', ['SB-Total'])).toBe(false);
  });

  it('setAsideAllowed: an eligible Indian-owned bidder keeps ISBEE and Buy Indian awards (Codex P2 on #3618)', () => {
    expect(setAsideAllowed('INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', ['Indian-SB'])).toBe(true);
    expect(setAsideAllowed('BUY INDIAN SET ASIDE', ['indian-sb', 'WOSB'])).toBe(true);
    expect(setAsideAllowed('INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)', ['SB-Total'])).toBe(false);
  });
});
