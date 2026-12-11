/**
 * Regression tests for #3178 — get_expiring_contracts ignores limit when competitionPool adds up to 50 rows,
 * and interleaves not_competed rows among competed ones.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
});
afterAll(() => vi.useRealTimers());

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));
vi.mock('@/lib/opportunities/competition-facts', async (orig) => ({
  ...(await orig<typeof import('@/lib/opportunities/competition-facts')>()),
  usaspendingCompetitionLookup: vi.fn(async () => null),
}));

import { expiringContracts, COMPETITION_LOOKUP_CAP } from './expiring-contracts';
import type { AwardCompetitionFields } from '@/lib/opportunities/competition-facts';

const WINDOW = { after: '2026-12-10', through: '2028-06-10', as_of: '2026-12-10', months: 18 };
const standaloneRow = (id: string, end = '2027-06-01', extra: Record<string, unknown> = {}) => ({
  contract_id: id,
  piid: id,
  incumbent_name: `Incumbent ${id}`,
  awarding_agency: 'Department of Veterans Affairs',
  awarding_sub_agency: null,
  naics_code: '561720',
  period_of_performance_current_end: end,
  place_of_performance_state: 'VA',
  place_of_performance_city: 'Norfolk',
  total_obligation: 1_000_000,
  description: 'Janitorial services',
  award_kind: 'standalone_contract',
  parent_vehicle_piid: null,
  parent_vehicle_id: null,
  competition_type: null,
  number_of_offers: null,
  set_aside_type: 'SB-Total',
  ...extra,
});

beforeEach(() => {
  queryMock.mockReset();
});

describe('#3178 get_expiring_contracts honors limit and competition order', () => {
  it('limit=5 returns <= 5 contracts even when competitionPool pulls 50 pooled rows on page 1', async () => {
    const pageRows = Array.from({ length: 5 }, (_, i) => standaloneRow(`P${i}`, `2027-04-0${i + 1}`));
    const pooledRows = Array.from({ length: COMPETITION_LOOKUP_CAP }, (_, i) => standaloneRow(`POOL${i}`, `2027-05-${String((i % 28) + 1).padStart(2, '0')}`));
    const allRows = [...pageRows, ...pooledRows];
    queryMock.mockResolvedValue({
      contracts: allRows,
      total: 120,
      count: 120,
      page_returned: 5,
      page_consumed: 5,
      duplicates_collapsed: 0,
      degraded: false,
      window: WINDOW,
      pool: { ranked: 120, top_ids: pooledRows.map((r) => r.contract_id), truncated: false, degraded: false },
    });

    const r = await expiringContracts(
      { naics: '561720', limit: 5 },
      { vehicleLookup: async () => null, competition: { lookup: async () => ({ extent_competed: 'A', number_of_offers_received: '4' }) } },
    );

    expect(r.contracts.length).toBeLessThanOrEqual(5);
    expect(r.contracts).toHaveLength(5);
    expect(r._meta.count).toBe(5);
    expect(r._meta.page).toMatchObject({ limit: 5, offset: 0, has_more: true });
    expect(r._meta.competition?.checked).toBe(5);
    expect(r._meta.competition?.not_checked).toBe(0);
  });

  it('bounds vehicles[], expiring_orders_in_window[], and unresolved_orders[] to limit as well', async () => {
    const orders = Array.from({ length: 12 }, (_, i) => ({
      ...standaloneRow(`ORD${i}`, `2027-06-${String(i + 1).padStart(2, '0')}`),
      award_kind: 'order_under_vehicle',
      parent_vehicle_piid: `VEH${i}`,
      parent_vehicle_id: `CONT_IDV_VEH${i}`,
    }));
    const unresolved = Array.from({ length: 8 }, (_, i) => ({
      ...standaloneRow(`UNR${i}`, `2027-07-${String(i + 1).padStart(2, '0')}`),
      award_kind: 'order_under_vehicle',
      parent_vehicle_piid: null,
      parent_vehicle_id: null,
    }));
    queryMock.mockResolvedValue({
      contracts: [...orders, ...unresolved],
      total: 40,
      count: 40,
      page_returned: 5,
      page_consumed: 5,
      duplicates_collapsed: 0,
      degraded: false,
      window: WINDOW,
    });

    const r = await expiringContracts(
      { naics: '561720', limit: 5 },
      { vehicleLookup: async (id) => ({ id, ordering_end_date: '2029-01-01' }) as never, competition: { lookup: async () => ({ extent_competed: 'A' }) } },
    );

    expect(r.expiring_orders_in_window.length).toBeLessThanOrEqual(5);
    expect(r.vehicles.length).toBeLessThanOrEqual(5);
    expect(r.unresolved_orders.length).toBeLessThanOrEqual(5);
    expect(r._meta.orders_rolled_up).toBe(r.expiring_orders_in_window.length);
  });

  it('orders pursuable (competed and unknown) contracts before not_competed within the page', async () => {
    const rows = [
      standaloneRow('SOLE1', '2027-04-01'),
      standaloneRow('COMP1', '2027-04-02'),
      standaloneRow('SOLE2', '2027-04-03'),
      standaloneRow('UNK1', '2027-04-04'),
      standaloneRow('COMP2', '2027-04-05'),
    ];
    const records: Record<string, AwardCompetitionFields | null> = {
      SOLE1: { extent_competed: 'B', extent_competed_description: 'NOT AVAILABLE FOR COMPETITION' },
      COMP1: { extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: '5' },
      SOLE2: { extent_competed: 'C', extent_competed_description: 'NOT COMPETED' },
      UNK1: null,
      COMP2: { extent_competed: 'F', extent_competed_description: 'COMPETED UNDER SAP', number_of_offers_received: '3' },
    };
    queryMock.mockResolvedValue({
      contracts: rows,
      total: 5,
      count: 5,
      page_returned: 5,
      page_consumed: 5,
      duplicates_collapsed: 0,
      degraded: false,
      window: WINDOW,
    });

    const r = await expiringContracts(
      { naics: '561720', limit: 5 },
      { vehicleLookup: async () => null, competition: { lookup: async (id) => records[id] ?? null } },
    );

    expect(r.contracts.map((c) => c.contract_id)).toEqual(['COMP1', 'UNK1', 'COMP2', 'SOLE1', 'SOLE2']);
  });

  it('keeps first-page records reachable across pages and enforces one combined limit budget across mixed record types', async () => {
    const rowA = standaloneRow('A', '2027-04-01');
    const rowB = {
      ...standaloneRow('B', '2027-05-01'),
      award_kind: 'order_under_vehicle',
      parent_vehicle_piid: 'VEH1',
      parent_vehicle_id: 'CONT_IDV_VEH1',
    };
    // Page 1 (offset 0, limit 1): DB page has [A], competitionPool appends higher-ranked [B].
    // Page 1 must return only 1 total record ([A]) and advance next_offset=1; page 2 returns [B].
    queryMock.mockImplementation(async (q: { upperExclusive?: boolean; offset?: number }) => {
      if (q.upperExclusive) {
        return { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW };
      }
      if ((q.offset ?? 0) === 0) {
        return {
          contracts: [rowA, rowB],
          total: 2,
          count: 2,
          page_returned: 1,
          page_consumed: 1,
          duplicates_collapsed: 0,
          degraded: false,
          window: WINDOW,
          pool: { ranked: 2, top_ids: ['B', 'A'], truncated: false, degraded: false },
        };
      }
      return {
        contracts: [rowB],
        total: 2,
        count: 2,
        page_returned: 1,
        page_consumed: 1,
        duplicates_collapsed: 0,
        degraded: false,
        window: WINDOW,
      };
    });

    const p1 = await expiringContracts(
      { naics: '561720', limit: 1, offset: 0 },
      { vehicleLookup: async () => null, competition: { lookup: async () => ({ extent_competed: 'A' }) } },
    );
    expect(p1.contracts.length + p1.expiring_orders_in_window.length + p1.unresolved_orders.length).toBe(1);
    expect(p1.contracts.map((c) => c.contract_id)).toEqual(['A']);
    expect(p1._meta.page).toMatchObject({ offset: 0, limit: 1, has_more: true, next_offset: 1 });

    const p2 = await expiringContracts(
      { naics: '561720', limit: 1, offset: p1._meta.page!.next_offset! },
      { vehicleLookup: async () => null, competition: { lookup: async () => ({ extent_competed: 'A' }) } },
    );
    expect(p2.contracts.length + p2.expiring_orders_in_window.length + p2.unresolved_orders.length).toBe(1);
    expect(p2.expiring_orders_in_window.map((o) => o.contract_id)).toEqual(['B']);
    expect(p2._meta.page).toMatchObject({ offset: 1, limit: 1, has_more: false, next_offset: null });
  });

  it('recomputes vehicle totals & holders from retained orders, and sets grounded/has_more honestly when an intent filter prunes all orders on the last page', async () => {
    const o1 = {
      ...standaloneRow('O1', '2027-06-01', { total_obligation: 100, incumbent_name: 'Alpha LLC' }),
      award_kind: 'order_under_vehicle',
      parent_vehicle_piid: 'VEH1',
      parent_vehicle_id: 'CONT_IDV_VEH1',
    };
    const o2 = {
      ...standaloneRow('O2', '2027-06-02', { total_obligation: 200, incumbent_name: 'Beta LLC' }),
      award_kind: 'order_under_vehicle',
      parent_vehicle_piid: 'VEH1',
      parent_vehicle_id: 'CONT_IDV_VEH1',
    };
    queryMock.mockResolvedValue({
      contracts: [o1, o2],
      total: 2,
      count: 2,
      page_returned: 2,
      page_consumed: 2,
      duplicates_collapsed: 0,
      degraded: false,
      window: WINDOW,
    });

    // Only O1 matches max_offers=1: vehicle aggregates must reflect ONLY O1 ($100, ['Alpha LLC']).
    const partial = await expiringContracts(
      { naics: '561720', limit: 5, max_offers: 1 },
      {
        vehicleLookup: async () => null,
        competition: {
          lookup: async (id) => (id === 'O1' ? { extent_competed: 'A', number_of_offers_received: '1' } : { extent_competed: 'A', number_of_offers_received: '4' }),
        },
      },
    );
    expect(partial.vehicles).toHaveLength(1);
    expect(partial.vehicles[0].orders_in_result).toBe(1);
    expect(partial.vehicles[0].orders_obligated_in_result).toBe(100);
    expect(partial.vehicles[0].holders_in_result).toEqual(['Alpha LLC']);
    expect(partial._meta.grounded).toBe(true);
    expect(partial._meta.page?.has_more).toBe(false);

    // Neither order matches max_offers=1 on the last DB page: grounded=false AND has_more=false.
    const empty = await expiringContracts(
      { naics: '561720', limit: 5, max_offers: 1 },
      {
        vehicleLookup: async () => null,
        competition: { lookup: async () => ({ extent_competed: 'A', number_of_offers_received: '5' }) },
      },
    );
    expect(empty.contracts).toHaveLength(0);
    expect(empty.vehicles).toHaveLength(0);
    expect(empty.expiring_orders_in_window).toHaveLength(0);
    expect(empty._meta.grounded).toBe(false);
    expect(empty._meta.page?.has_more).toBe(false);
    expect(empty._meta.page?.next_offset).toBeNull();
  });

  it('_ai_hint labels the actual earliest-expiring returned contract as soonest even after competed-first reordering', async () => {
    const prev = process.env.MCP_ENABLE_AI_HINT;
    process.env.MCP_ENABLE_AI_HINT = 'true';
    try {
      const rows = [
        standaloneRow('EARLY_SOLE', '2027-04-01', { incumbent_name: 'Early Sole Inc' }),
        standaloneRow('LATE_COMP', '2027-09-15', { incumbent_name: 'Late Comp Inc' }),
      ];
      queryMock.mockResolvedValue({
        contracts: rows,
        total: 2,
        count: 2,
        page_returned: 2,
        page_consumed: 2,
        duplicates_collapsed: 0,
        degraded: false,
        window: WINDOW,
      });
      const r = await expiringContracts(
        { naics: '561720', limit: 5 },
        {
          vehicleLookup: async () => null,
          competition: {
            lookup: async (id) => (id === 'EARLY_SOLE' ? { extent_competed: 'C' } : { extent_competed: 'A', number_of_offers_received: '3' }),
          },
        },
      );
      expect(r.contracts.map((c) => c.contract_id)).toEqual(['LATE_COMP', 'EARLY_SOLE']);
      expect(r._ai_hint?.summary).toContain('soonest: Early Sole Inc');
      expect(r._ai_hint?.summary).toContain('ends 2027-04-01');
    } finally {
      if (prev === undefined) delete process.env.MCP_ENABLE_AI_HINT;
      else process.env.MCP_ENABLE_AI_HINT = prev;
    }
  });
});
