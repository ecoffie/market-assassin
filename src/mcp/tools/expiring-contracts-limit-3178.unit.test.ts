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
});
