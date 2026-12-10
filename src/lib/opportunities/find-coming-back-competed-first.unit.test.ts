/**
 * Issue #3176: Coming back must rank competed and unknown/not-established rows ahead of
 * not_competed rows WITHIN each evidence tier, server-side, BEFORE paging — on both MCP
 * (`findOpportunities`) and the Opportunity Map (`buildRecompeteMapBody`, CLAUDE.md rule 9).
 *
 * Reproduces both live probes:
 *   1. query="cybersecurity services", agency="Army" (FMS / 8(a) sole-source rows ending soonest)
 *   2. query="janitorial services", location="Florida" (AbilityOne rows ending soonest)
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findOpportunities } from './find-opportunities';
import type { AwardCompetitionFields, CompetitionLookup } from './competition-facts';
import { mapsRecompeteRequest } from '@/lib/recompete/maps-recompete-discovery';
import { buildRecompeteMapBody } from '@/lib/recompete/recompete-map-paths';

type Row = Record<string, unknown>;

function fakeClient(recompetes: Row[]) {
  const make = (table: string) => {
    let head = false;
    let lim: number | null = null;
    const rows = table === 'recompete_opportunities' ? recompetes : [];
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch']) {
      b[m] = (...args: unknown[]) => {
        if (m === 'select' && (args[1] as { head?: boolean } | undefined)?.head) head = true;
        if (m === 'limit') lim = Number(args[0]);
        return b;
      };
    }
    b.then = (resolve: (v: unknown) => unknown) =>
      resolve(head ? { data: null, count: rows.length, error: null } : { data: lim == null ? rows : rows.slice(0, lim), count: rows.length, error: null });
    return b;
  };
  return { from: (t: string) => make(t) } as never;
}

const FAR = '2099-01-01T00:00:00+00:00';

const cyberRow = (id: string, endDate: string, direct: boolean, holder: string): Row => ({
  contract_id: `CONT_AWD_${id}_9700_-NONE-_-NONE-`,
  piid: id,
  incumbent_name: holder,
  incumbent_uei: `UEI_${id}`,
  awarding_agency: 'Department of Defense',
  awarding_sub_agency: 'Department of the Army',
  naics_code: direct ? '541512' : '541519',
  naics_description: direct ? 'COMPUTER SYSTEMS DESIGN SERVICES' : 'OTHER COMPUTER RELATED SERVICES',
  psc_code: direct ? 'DJ01' : 'DF01',
  psc_description: direct ? 'IT AND TELECOM - SECURITY AND COMPLIANCE SUPPORT SERVICES' : 'IT AND TELECOM - IT MANAGEMENT SUPPORT SERVICES',
  description: direct ? 'ARMY CYBERSECURITY SERVICES AND ZERO TRUST SUPPORT' : 'ENTERPRISE IT PROGRAM MANAGEMENT SUPPORT',
  potential_total_value: 5_000_000,
  total_obligation: 3_000_000,
  period_of_performance_current_end: endDate,
  place_of_performance_state: 'VA',
  place_of_performance_city: 'FORT BELVOIR',
  set_aside_type: null,
  recompete_likelihood: 'high',
  map_lat: 38.7,
  map_lng: -77.1,
  last_synced_at: FAR,
  contract_type: 'DEFINITIVE CONTRACT',
});

const flJanitorialRow = (id: string, endDate: string, holder: string, setAside: string | null = null): Row => ({
  contract_id: `CONT_AWD_${id}_7014_-NONE-_-NONE-`,
  piid: id,
  incumbent_name: holder,
  incumbent_uei: `UEI_${id}`,
  awarding_agency: 'General Services Administration',
  awarding_sub_agency: 'Public Buildings Service',
  naics_code: '561720',
  naics_description: 'JANITORIAL SERVICES',
  psc_code: 'S201',
  psc_description: 'HOUSEKEEPING- CUSTODIAL JANITORIAL',
  description: 'RECURRING JANITORIAL SERVICES FOR FEDERAL BUILDINGS',
  potential_total_value: 2_000_000,
  total_obligation: 1_500_000,
  period_of_performance_current_end: endDate,
  place_of_performance_state: 'FL',
  place_of_performance_city: 'TAMPA',
  set_aside_type: setAside,
  recompete_likelihood: 'high',
  map_lat: 27.95,
  map_lng: -82.46,
  last_synced_at: FAR,
  contract_type: 'DEFINITIVE CONTRACT',
});

const COMPETED: AwardCompetitionFields = {
  extent_competed: 'A',
  extent_competed_description: 'FULL AND OPEN COMPETITION',
  type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL',
  number_of_offers_received: 5,
};
const SOLE_SOURCE_FMS: AwardCompetitionFields = {
  extent_competed: 'C',
  extent_competed_description: 'NOT COMPETED',
  other_than_full_and_open_description: 'INTERNATIONAL AGREEMENT',
};
const SOLE_SOURCE_8A: AwardCompetitionFields = {
  extent_competed: 'C',
  extent_competed_description: 'NOT COMPETED',
  type_set_aside_description: '8(A) SOLE SOURCE',
};
const ABILITY_ONE: AwardCompetitionFields = {
  extent_competed: 'B',
  extent_competed_description: 'NOT AVAILABLE FOR COMPETITION',
  other_than_full_and_open_description: 'AUTHORIZED BY STATUTE',
  business_categories: ['AbilityOne Program Participant'],
};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T12:00:00Z'));
});
afterAll(() => { vi.useRealTimers(); });

describe('Coming back ranks competed & unknown ahead of not_competed BEFORE paging (#3176)', () => {
  it('repro 1 (cybersecurity services + Army): page 1 does not open with not_competed, preserves tier order, and loses no row across pages', async () => {
    // End-date order puts 3 not_competed DIRECT_MATCH rows first, then 2 competed + 1 unknown DIRECT_MATCH,
    // plus 3 competed RELATED_MARKET_CANDIDATE rows.
    const rows = [
      cyberRow('NC1', '2027-01-10', true, 'FMS SOLE SOURCE INC'),
      cyberRow('NC2', '2027-01-20', true, 'EIGHT A SOLE SOURCE LLC'),
      cyberRow('NC3', '2027-02-01', true, 'OTHER SOLE SOURCE CORP'),
      cyberRow('CMP1', '2027-02-15', true, 'COMPETED CYBER ONE LLC'),
      cyberRow('CMP2', '2027-03-01', true, 'COMPETED CYBER TWO LLC'),
      cyberRow('UNK1', '2027-03-10', true, 'UNKNOWN COMP CYBER LLC'),
      cyberRow('REL1', '2027-01-05', false, 'RELATED IT ONE LLC'),
      cyberRow('REL2', '2027-01-15', false, 'RELATED IT TWO LLC'),
      cyberRow('REL3', '2027-01-25', false, 'RELATED IT THREE LLC'),
    ];
    const byId: Record<string, AwardCompetitionFields | null> = {
      'CONT_AWD_NC1_9700_-NONE-_-NONE-': SOLE_SOURCE_FMS,
      'CONT_AWD_NC2_9700_-NONE-_-NONE-': SOLE_SOURCE_8A,
      'CONT_AWD_NC3_9700_-NONE-_-NONE-': SOLE_SOURCE_FMS,
      'CONT_AWD_CMP1_9700_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_CMP2_9700_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_UNK1_9700_-NONE-_-NONE-': null,
      'CONT_AWD_REL1_9700_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_REL2_9700_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_REL3_9700_-NONE-_-NONE-': COMPETED,
    };
    const competitionLookup: CompetitionLookup = async (id) => byId[id] ?? null;

    const runPage = (offset: number) => findOpportunities(
      {
        query: 'cybersecurity services',
        agency: 'Army',
        limit_per_horizon: 3,
        offset_per_horizon: offset,
        horizons: { open_now: false, coming_back: true, coming_soon: false },
      },
      { client: fakeClient(rows), competitionLookup },
    );

    const p1 = await runPage(0);
    const p2 = await runPage(3);
    const p3 = await runPage(6);

    const p1Items = p1.horizons.coming_back.items;
    const p2Items = p2.horizons.coming_back.items;
    const p3Items = p3.horizons.coming_back.items;

    // Page 1 must NOT open with not_competed; it gets the 2 competed + 1 unknown DIRECT_MATCH rows.
    expect(p1Items.map((i) => i.piid)).toEqual(['CMP1', 'CMP2', 'UNK1']);
    expect(p1Items.every((i) => i.evidence_class === 'DIRECT_MATCH')).toBe(true);
    expect((p1Items[0].competition as { class: string }).class).toBe('competed');
    expect(p1.horizons.coming_back.competition_counts).toEqual({ competed: 2, not_competed: 0, unknown: 1 });

    // Page 2 gets the 3 not_competed DIRECT_MATCH rows (still before RELATED_MARKET_CANDIDATE).
    expect(p2Items.map((i) => i.piid)).toEqual(['NC1', 'NC2', 'NC3']);
    expect(p2Items.every((i) => i.evidence_class === 'DIRECT_MATCH')).toBe(true);
    expect(p2Items.every((i) => (i.competition as { class: string }).class === 'not_competed')).toBe(true);

    // Page 3 gets the 3 RELATED_MARKET_CANDIDATE rows.
    expect(p3Items.map((i) => i.piid)).toEqual(['REL1', 'REL2', 'REL3']);
    expect(p3Items.every((i) => i.evidence_class === 'RELATED_MARKET_CANDIDATE')).toBe(true);

    // No row lost or duplicated across all pages.
    const allPiids = [...p1Items, ...p2Items, ...p3Items].map((i) => String(i.piid));
    expect(allPiids).toHaveLength(rows.length);
    expect(new Set(allPiids).size).toBe(rows.length);
  });

  it('repro 2 (janitorial services + Florida): AbilityOne not_competed rows never open page 1 when competed rows exist', async () => {
    const rows = [
      flJanitorialRow('AO1', '2027-01-10', 'ABILITYONE ONE INC'),
      flJanitorialRow('AO2', '2027-01-20', 'ABILITYONE TWO INC'),
      flJanitorialRow('AO3', '2027-02-01', 'ABILITYONE THREE INC'),
      flJanitorialRow('CMP1', '2027-02-15', 'COMPETED CLEANING ONE LLC'),
      flJanitorialRow('CMP2', '2027-03-01', 'COMPETED CLEANING TWO LLC'),
    ];
    const byId: Record<string, AwardCompetitionFields | null> = {
      'CONT_AWD_AO1_7014_-NONE-_-NONE-': ABILITY_ONE,
      'CONT_AWD_AO2_7014_-NONE-_-NONE-': ABILITY_ONE,
      'CONT_AWD_AO3_7014_-NONE-_-NONE-': ABILITY_ONE,
      'CONT_AWD_CMP1_7014_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_CMP2_7014_-NONE-_-NONE-': COMPETED,
    };
    const competitionLookup: CompetitionLookup = async (id) => byId[id] ?? null;

    const p1 = await findOpportunities(
      {
        query: 'janitorial services',
        location: 'Florida',
        limit_per_horizon: 3,
        offset_per_horizon: 0,
        horizons: { open_now: false, coming_back: true, coming_soon: false },
      },
      { client: fakeClient(rows), competitionLookup },
    );
    const p2 = await findOpportunities(
      {
        query: 'janitorial services',
        location: 'Florida',
        limit_per_horizon: 3,
        offset_per_horizon: 3,
        horizons: { open_now: false, coming_back: true, coming_soon: false },
      },
      { client: fakeClient(rows), competitionLookup },
    );

    expect(p1.horizons.coming_back.items.map((i) => i.piid)).toEqual(['CMP1', 'CMP2', 'AO1']);
    expect(p2.horizons.coming_back.items.map((i) => i.piid)).toEqual(['AO2', 'AO3']);
    const all = [...p1.horizons.coming_back.items, ...p2.horizons.coming_back.items].map((i) => i.piid);
    expect(all).toHaveLength(5);
    expect(new Set(all).size).toBe(5);
  });

  it('App Map parity (CLAUDE.md rule 9): buildRecompeteMapBody orders competed/unknown pins ahead of known not_competed pins without dropping rows', () => {
    const req = mapsRecompeteRequest((k) => ({ q: 'janitorial services', state: 'FL' } as Record<string, string | null>)[k] ?? null, {
      ctx: { today: '2026-11-22', fiscalYear: 2027 },
    });
    const mapRows = [
      { ...flJanitorialRow('SS1', '2027-01-10', 'EIGHT A SOLE SOURCE LLC', '8(a) Sole Source'), competition_type: null },
      { ...flJanitorialRow('NC1', '2027-01-15', 'ABILITYONE INC', null), competition_type: 'Not competed · AbilityOne' },
      { ...flJanitorialRow('CMP1', '2027-02-01', 'COMPETED CLEANING LLC', 'SB-Total'), competition_type: 'Competed · SB set-aside' },
      { ...flJanitorialRow('UNK1', '2027-02-10', 'UNKNOWN CLEANING LLC', null), competition_type: null },
    ];
    const body = buildRecompeteMapBody(req, {
      total: mapRows.length,
      unmapped: 0,
      inView: mapRows.length,
      pins: mapRows,
      followOns: [],
      ms: 5,
    });
    expect(body.pins.map((p) => p.sol)).toEqual(['CMP1', 'UNK1', 'SS1', 'NC1']);
    expect(body.pins).toHaveLength(mapRows.length);
  });

  it('never crosses evidence tiers or drops rows when every DIRECT_MATCH row is not_competed', async () => {
    const rows = [
      cyberRow('NC1', '2027-01-10', true, 'SOLE SOURCE ONE'),
      cyberRow('NC2', '2027-01-20', true, 'SOLE SOURCE TWO'),
      cyberRow('REL1', '2027-01-05', false, 'RELATED COMPETED ONE'),
      cyberRow('REL2', '2027-01-15', false, 'RELATED COMPETED TWO'),
    ];
    const byId: Record<string, AwardCompetitionFields | null> = {
      'CONT_AWD_NC1_9700_-NONE-_-NONE-': SOLE_SOURCE_FMS,
      'CONT_AWD_NC2_9700_-NONE-_-NONE-': SOLE_SOURCE_8A,
      'CONT_AWD_REL1_9700_-NONE-_-NONE-': COMPETED,
      'CONT_AWD_REL2_9700_-NONE-_-NONE-': COMPETED,
    };
    const res = await findOpportunities(
      {
        query: 'cybersecurity services',
        agency: 'Army',
        limit_per_horizon: 4,
        horizons: { open_now: false, coming_back: true, coming_soon: false },
      },
      { client: fakeClient(rows), competitionLookup: async (id) => byId[id] ?? null },
    );
    expect(res.horizons.coming_back.items.map((i) => i.piid)).toEqual(['NC1', 'NC2', 'REL1', 'REL2']);
  });

  it('stops scanning early when leading rows in the tier are already competed (no wasted lookups on later tiers)', async () => {
    const rows = [
      cyberRow('CMP1', '2027-01-10', true, 'COMPETED ONE'),
      cyberRow('CMP2', '2027-01-20', true, 'COMPETED TWO'),
      cyberRow('CMP3', '2027-01-30', true, 'COMPETED THREE'),
      cyberRow('CMP4', '2027-02-10', true, 'COMPETED FOUR'),
      cyberRow('REL1', '2027-01-05', false, 'RELATED ONE'),
    ];
    const lookedUp: string[] = [];
    const competitionLookup: CompetitionLookup = async (id) => {
      lookedUp.push(id);
      return COMPETED;
    };
    const res = await findOpportunities(
      {
        query: 'cybersecurity services',
        agency: 'Army',
        limit_per_horizon: 3,
        horizons: { open_now: false, coming_back: true, coming_soon: false },
      },
      { client: fakeClient(rows), competitionLookup },
    );
    expect(res.horizons.coming_back.items.map((i) => i.piid)).toEqual(['CMP1', 'CMP2', 'CMP3']);
    expect(lookedUp).toHaveLength(3);
  });
});
