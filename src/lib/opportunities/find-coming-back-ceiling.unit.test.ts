/**
 * Twin of get_expiring_contracts (PR #3630, side-by-side miss FA857125P0025, 2026-12-22): find_opportunities Coming back
 * reads the SAME award record for each row (the competition lookup) and used to drop its base_and_all_options, so a
 * ceiling the stored row hides (the obligation copy) stayed "unknown" here while get_expiring_contracts showed it.
 * One rule now (ceilingWithAwardRecord, contract-value.ts); these tests pin both producers to it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', async (orig) => ({
  ...(await orig<typeof import('@/lib/recompete/query')>()),
  queryExpiringContracts: queryMock,
}));

import { findOpportunities } from './find-opportunities';
import { expiringContracts } from '@/mcp/tools/expiring-contracts';
import type { AwardCompetitionFields, CompetitionLookup } from './competition-facts';
import { recompeteRowAnnotations } from '@/lib/recompete/annotate';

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
const idFor = (piid: string) => `CONT_AWD_${piid}_9700_-NONE-_-NONE-`;

// The stored recompete row shape: potential_total_value is the obligation copied over unless `potential` says otherwise.
const stored = (piid: string, obligation: number, potential: number | null): Row => ({
  contract_id: idFor(piid),
  piid,
  incumbent_name: `HOLDER ${piid} LLC`,
  incumbent_uei: `UEI_${piid}`,
  awarding_agency: 'Department of Defense',
  awarding_sub_agency: 'Department of the Air Force',
  naics_code: '561720',
  naics_description: 'JANITORIAL SERVICES',
  psc_code: 'S201',
  psc_description: 'HOUSEKEEPING- CUSTODIAL JANITORIAL',
  description: 'JANITORIAL SERVICES FOR BASE FACILITIES',
  potential_total_value: potential,
  total_obligation: obligation,
  period_of_performance_current_end: '2027-03-01',
  place_of_performance_state: 'OH',
  place_of_performance_city: 'DAYTON',
  set_aside_type: null,
  recompete_likelihood: 'high',
  map_lat: 39.7,
  map_lng: -84.1,
  last_synced_at: FAR,
  contract_type: 'DEFINITIVE CONTRACT',
});

const RECORD: AwardCompetitionFields = { extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: 3 };

const runFind = (rows: Row[], competitionLookup: CompetitionLookup | null) =>
  findOpportunities(
    { query: 'janitorial services', limit_per_horizon: 10, horizons: { open_now: false, coming_back: true, coming_soon: false } },
    { client: fakeClient(rows), competitionLookup },
  );

const itemFor = (r: Awaited<ReturnType<typeof runFind>>, piid: string) => {
  const it = r.horizons.coming_back.items.find((i) => i.piid === piid);
  if (!it) throw new Error(`no Coming back item for ${piid}`);
  return it;
};

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { queryMock.mockReset(); });

describe('find_opportunities Coming back: the award record read for a row supplies a ceiling the stored row hides', () => {
  it('FA857125P0025 shape ($119,700 obligated, ceiling hidden): filled to $299,250 and labelled award_record', async () => {
    const r = await runFind([stored('FA857125P0025', 119_700, 119_700)], async () => ({ ...RECORD, base_and_all_options: 299_250 }));
    expect(itemFor(r, 'FA857125P0025')).toMatchObject({
      potential_total_value: 299_250,
      ceiling_basis: 'award_record',
      total_obligation: 119_700,
      value_label: '$299K',
    });
  });

  it('a source-reported ceiling is kept even when the record reports another', async () => {
    const r = await runFind([stored('SRC1', 100_000, 500_000)], async () => ({ ...RECORD, base_and_all_options: 900_000 }));
    expect(itemFor(r, 'SRC1')).toMatchObject({ potential_total_value: 500_000, ceiling_basis: 'source_reported', value_label: '$500K' });
  });

  it('a record without a positive ceiling leaves an unknown ceiling unknown (never the obligation)', async () => {
    const r = await runFind(
      [stored('NOC1', 100_000, 100_000), stored('NOC2', 100_000, 100_000), stored('NOC3', 100_000, 100_000)],
      async (id) => (id === idFor('NOC1') ? RECORD : id === idFor('NOC2') ? { ...RECORD, base_and_all_options: 0 } : null),
    );
    for (const piid of ['NOC1', 'NOC2', 'NOC3']) {
      expect(itemFor(r, piid)).toMatchObject({ potential_total_value: null, ceiling_basis: 'not_established', total_obligation: 100_000 });
    }
  });

  it('with the competition lookup off, no award record is read and the ceiling stays unknown', async () => {
    const r = await runFind([stored('OFF1', 119_700, 119_700)], null);
    expect(itemFor(r, 'OFF1')).toMatchObject({ potential_total_value: null, ceiling_basis: 'not_established' });
  });
});

describe('twin parity: get_expiring_contracts and find_opportunities agree on one row + one award record', () => {
  const cases: Array<[string, Row, AwardCompetitionFields | null]> = [
    ['hidden ceiling, record reports one', stored('PAR1', 119_700, 119_700), { ...RECORD, base_and_all_options: 299_250 }],
    ['source-reported ceiling, record differs', stored('PAR2', 100_000, 500_000), { ...RECORD, base_and_all_options: 900_000 }],
    ['hidden ceiling, record reports none', stored('PAR3', 100_000, 100_000), RECORD],
    ['hidden ceiling, record unreadable', stored('PAR4', 100_000, 100_000), null],
    ['hidden ceiling, record ceiling is a numeric string', stored('PAR5', 100_000, 100_000), { ...RECORD, base_and_all_options: '250000.5' }],
  ];
  it.each(cases)('%s', async (_name, row, record) => {
    const lookup: CompetitionLookup = async () => record;
    const found = await runFind([row], lookup);
    const piid = String(row.piid);
    const fromFind = itemFor(found, piid);

    const a = recompeteRowAnnotations(row as Parameters<typeof recompeteRowAnnotations>[0]);
    queryMock.mockResolvedValue({
      contracts: [{ ...row, award_kind: 'standalone_contract', parent_vehicle_piid: null, parent_vehicle_id: null, competition_type: null, number_of_offers: null, potential_total_value: a.potential_total_value, ceiling_basis: a.ceiling_basis }],
      total: 1, count: 1, duplicates_collapsed: 0, degraded: false,
      window: { after: '2026-12-22', through: '2028-06-22', as_of: '2026-12-22', months: 18 },
    });
    const expiring = await expiringContracts({ naics: '561720' }, { vehicleLookup: async () => null, competition: { lookup } });
    const fromExpiring = expiring.contracts.find((c) => c.piid === piid)!;

    expect({ value: fromFind.potential_total_value, basis: fromFind.ceiling_basis })
      .toEqual({ value: fromExpiring.potential_total_value, basis: fromExpiring.ceiling_basis });
  });
});
