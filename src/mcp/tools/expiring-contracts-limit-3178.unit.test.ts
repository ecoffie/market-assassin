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
  describe('intent filter never skips a matching page row (Reviewer A item 1)', () => {
    type Kind = 'standalone' | 'order' | 'unresolved';
    const spec: Array<[string, Kind, boolean]> = [
      ['S0', 'standalone', true], ['S1', 'standalone', false], ['O2', 'order', true], ['U3', 'unresolved', false], ['S4', 'standalone', true],
      ['S5', 'standalone', true], ['O6', 'order', true], ['S7', 'standalone', false], ['U8', 'unresolved', false], ['S9', 'standalone', true],
      ['S10', 'standalone', true], ['O11', 'order', false], ['S12', 'standalone', true], ['O13', 'order', true], ['S14', 'standalone', true],
    ];
    const db = spec.map(([id, kind], i) => {
      const end = `2027-05-${String(i + 1).padStart(2, '0')}`;
      if (kind === 'standalone') return standaloneRow(id, end);
      return {
        ...standaloneRow(id, end),
        award_kind: 'order_under_vehicle',
        parent_vehicle_piid: kind === 'order' ? `VEH-${id}` : null,
        parent_vehicle_id: kind === 'order' ? `CONT_IDV_${id}` : null,
      };
    });
    const matches = new Set(spec.filter(([, , m]) => m).map(([id]) => id));
    // Unresolved orders carry no competition facts, so the intent filter never removes them: they are listed regardless.
    const expectedEverywhere = new Set([...matches, ...spec.filter(([, k]) => k === 'unresolved').map(([id]) => id)]);
    const POOLED = ['S9', 'S10', 'S12', 'S14'];

    const installDb = () => queryMock.mockImplementation(async (q: { upperExclusive?: boolean; offset?: number; limit?: number; competitionPool?: unknown }) => {
      if (q.upperExclusive) return { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW };
      const offset = q.offset ?? 0;
      const limit = q.limit ?? 50;
      const page = db.slice(offset, offset + limit);
      const withPool = offset === 0 && !!q.competitionPool;
      const pooled = withPool ? db.filter((r) => POOLED.includes(r.contract_id) && !page.includes(r)) : [];
      return {
        contracts: [...page, ...pooled].map((r) => ({ ...r })),
        total: db.length,
        count: db.length,
        page_returned: page.length,
        page_consumed: page.length,
        duplicates_collapsed: 0,
        degraded: false,
        window: WINDOW,
        ...(withPool ? { pool: { ranked: db.length, top_ids: [...POOLED, ...db.map((r) => r.contract_id)], truncated: false, degraded: false } } : {}),
      };
    });
    const deps = {
      vehicleLookup: async () => null,
      competition: {
        lookup: async (id: string): Promise<AwardCompetitionFields | null> => {
          const bare = id.replace(/^CONT_IDV_/, '');
          return matches.has(bare)
            ? { extent_competed: 'C', extent_competed_description: 'NOT COMPETED', number_of_offers_received: '1' }
            : { extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: '4' };
        },
      },
    } as never;
    const idsOf = (r: Awaited<ReturnType<typeof expiringContracts>>) => [
      ...r.contracts.map((c) => c.contract_id),
      ...r.expiring_orders_in_window.map((o) => o.contract_id),
      ...r.unresolved_orders.map((o) => o.contract_id),
    ];

    async function walk(args: { competition?: 'not_competed'; max_offers?: number }) {
      const pages: string[][] = [];
      let offset = 0;
      for (let guard = 0; guard < 10; guard++) {
        const r = await expiringContracts({ naics: '561720', limit: 5, offset, ...args }, deps);
        const ids = idsOf(r);
        expect(ids.length).toBeLessThanOrEqual(5);
        pages.push(ids);
        const next = r._meta.page?.next_offset;
        if (next == null) break;
        offset = next;
      }
      return pages;
    }

    it('max_offers=1: page 1 keeps every matching DB page row (orders and unresolved included) and the pooled extras only fill leftover budget', async () => {
      installDb();
      const pages = await walk({ max_offers: 1 });
      expect(pages).toHaveLength(3);
      for (const id of ['S0', 'O2', 'U3', 'S4']) expect(pages[0]).toContain(id);
      expect(pages[0]).toHaveLength(5);
      expect(new Set(pages.flat())).toEqual(expectedEverywhere);
    });

    it('competition=not_competed: every matching row appears across successive pages', async () => {
      installDb();
      const pages = await walk({ competition: 'not_competed' });
      expect(new Set(pages.flat())).toEqual(expectedEverywhere);
      for (const id of ['S0', 'O2', 'U3', 'S4']) expect(pages[0]).toContain(id);
    });

    it('a smaller limit still keeps every matching page row (limit=4 page = S0,S1,O2,U3) and cursor advances over exactly that page', async () => {
      installDb();
      const r = await expiringContracts({ naics: '561720', limit: 4, max_offers: 1 }, deps);
      const ids = idsOf(r);
      for (const id of ['S0', 'O2', 'U3']) expect(ids).toContain(id);
      expect(ids).toHaveLength(4);
      expect(r._meta.page).toMatchObject({ offset: 0, limit: 4, next_offset: 4, has_more: true });
    });
  });
});
