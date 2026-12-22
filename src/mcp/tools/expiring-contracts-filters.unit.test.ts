/**
 * Ask Mindy Phase 1 (P1-2): get_expiring_contracts must never silently drop a filter, and an
 * in-window task order must never be visible only inside vehicles[].
 *
 * Baseline failures this guards (R1/R2, 2026-11-13): a NAICS array was dropped by a
 * `typeof === 'string'` guard (query went national), a comma list exact-matched to 0, "Tennessee"
 * returned 0, and the correct 561320/TN call returned contracts:[] with count 0 while the
 * qualifying orders (36C24927N0097, 15JA4522F00000022) sat nested under vehicles[].
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/recompete/query', () => ({ queryExpiringContracts: queryMock }));

import { expiringContracts, resolveNaicsArg, resolveStateArg } from './expiring-contracts';
import { annotateResultContract } from '@/lib/mcp/result-contract';
import { runMcpTool, toolParameters } from '@/lib/mcp/tool-registry';

const WINDOW = { after: '2026-11-14', through: '2028-05-14', as_of: '2026-11-14', months: 18 };
const order = (id: string, piid: string, parent: string, end: string, state = 'TN') => ({
  contract_id: id, piid, incumbent_name: 'AllPro', awarding_agency: 'Department of Veterans Affairs',
  awarding_sub_agency: null, naics_code: '561320', period_of_performance_current_end: end,
  place_of_performance_state: state, place_of_performance_city: 'Memphis', total_obligation: 100000,
  description: 'temporary staffing', award_kind: 'order_under_vehicle',
  parent_vehicle_piid: parent, parent_vehicle_id: `CONT_IDV_${parent}_1`,
});
const standalone = (id: string) => ({
  contract_id: id, piid: id, incumbent_name: 'X', awarding_agency: 'DOE', awarding_sub_agency: null,
  naics_code: '561110', period_of_performance_current_end: '2027-06-01', place_of_performance_state: 'TN',
  place_of_performance_city: 'Oak Ridge', total_obligation: 5, description: 'clerical', award_kind: 'standalone_contract',
  parent_vehicle_piid: null, parent_vehicle_id: null,
});
const noLookup = { vehicleLookup: async () => null };

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockResolvedValue({ contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
});

describe('argument normalization (never silently dropped)', () => {
  it('NAICS: string, comma list, array, and junk is reported', () => {
    expect(resolveNaicsArg('561320')).toEqual({ codes: ['561320'], invalid: [] });
    expect(resolveNaicsArg('5613, 5611,4931')).toEqual({ codes: ['5613', '5611', '4931'], invalid: [] });
    expect(resolveNaicsArg(['5613', '5611'])).toEqual({ codes: ['5613', '5611'], invalid: [] });
    expect(resolveNaicsArg('staffing')).toEqual({ codes: [], invalid: ['staffing'] });
  });
  it('States: names, codes, "or" lists, arrays; the Oregon code OR survives', () => {
    expect(resolveStateArg('Tennessee').codes).toEqual(['TN']);
    expect(resolveStateArg('Tennessee, Mississippi or Arkansas').codes).toEqual(['TN', 'MS', 'AR']);
    expect(resolveStateArg(['TN', 'ms', 'Arkansas']).codes).toEqual(['TN', 'MS', 'AR']);
    expect(resolveStateArg('OR').codes).toEqual(['OR']);
    expect(resolveStateArg('New York and New Jersey').codes).toEqual(['NY', 'NJ']);
    expect(resolveStateArg('Narnia')).toEqual({ codes: [], invalid: ['Narnia'] });
  });
});

describe('query receives every filter', () => {
  it('passes a comma NAICS list and a multi-state name list to the query as arrays', async () => {
    await expiringContracts({ naics: '5613,5611,4931', state: 'TN, MS or Arkansas' }, noLookup);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ naicsCodes: ['5613', '5611', '4931'], states: ['TN', 'MS', 'AR'] }));
  });
  it('an unrecognizable state is NOT dropped: no query runs, result is filter_not_applied', async () => {
    const r = await expiringContracts({ naics: '561320', state: 'Narnia' }, noLookup);
    expect(queryMock).not.toHaveBeenCalled();
    expect(r._meta).toMatchObject({ grounded: false, result_state: 'filter_not_applied', records_in_window: 0 });
    expect(r._meta.ignored_args).toEqual([expect.objectContaining({ arg: 'state', value: 'Narnia', reason: 'invalid_value' })]);
  });
  it('an all-junk NAICS is not dropped either (would have answered an all-industry question)', async () => {
    const r = await expiringContracts({ naics: 'staffing', state: 'TN' }, noLookup);
    expect(queryMock).not.toHaveBeenCalled();
    expect(r._meta.result_state).toBe('filter_not_applied');
  });
  it('a partly valid list runs with the valid values and reports the rest', async () => {
    queryMock.mockResolvedValue({ contracts: [standalone('S1')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561320', state: 'TN, Narnia' }, noLookup);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ states: ['TN'] }));
    annotateResultContract(r, { naics: '561320', state: 'TN, Narnia' }, toolParameters('get_expiring_contracts'));
    expect(r._meta).toMatchObject({ applied_filters: { state: ['TN'] }, result_state: 'partial' });
  });
});

describe('in-window orders are listed at top level', () => {
  it('R1/R2 shape: contracts:[] but orders exist -> expiring_orders_in_window and records_in_window carry them', async () => {
    queryMock.mockResolvedValue({
      contracts: [
        order('O1', '36C24927N0097', '36C24918D0001', '2027-03-31'),
        order('O2', '15JA4522F00000022', '15JA4519D0002', '2027-09-07'),
      ],
      total: 2, count: 2, duplicates_collapsed: 0, degraded: false, window: WINDOW,
    });
    const r = await expiringContracts({ naics: '561320', state: 'Tennessee' }, noLookup);
    expect(r.contracts).toEqual([]);
    expect(r._meta.count).toBe(0); // existing field unchanged (standalone only)
    expect(r.vehicles.flatMap((v) => v.orders.map((o) => o.piid))).toEqual(['36C24927N0097', '15JA4522F00000022']); // unchanged
    expect(r.expiring_orders_in_window.map((o) => o.piid)).toEqual(['36C24927N0097', '15JA4522F00000022']);
    expect(r.expiring_orders_in_window[0]).toMatchObject({ place_of_performance_state: 'TN', parent_vehicle_piid: '36C24918D0001' });
    expect(r._meta).toMatchObject({ grounded: true, expiring_orders_in_window: 2, records_in_window: 2, window: WINDOW });
    annotateResultContract(r, { naics: '561320', state: 'Tennessee' }, toolParameters('get_expiring_contracts'));
    expect(r._meta.result_state).toBe('results');
  });
  it('flags a row-limited result as incomplete (partial), never as the full list', async () => {
    queryMock.mockResolvedValue({ contracts: [standalone('S1')], total: 37, count: 37, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '5611', limit: 1 }, noLookup);
    expect(r._meta.incomplete_reason).toMatch(/returned records 1-1 of 37 matching; call again with offset=1/);
    annotateResultContract(r, { naics: '5611', limit: 1 }, toolParameters('get_expiring_contracts'));
    expect(r._meta.result_state).toBe('partial');
  });
  it('an errored query stays unavailable, not a zero', async () => {
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: true, window: WINDOW });
    const r = await expiringContracts({ naics: '561320' }, noLookup);
    annotateResultContract(r, { naics: '561320' }, toolParameters('get_expiring_contracts'));
    expect(r._meta.result_state).toBe('unavailable');
  });
});

describe('through the registry (what chat and MCP actually call)', () => {
  it('a NAICS array from the model reaches the query and is not reported as ignored', async () => {
    const { result } = await runMcpTool('get_expiring_contracts', { naics: ['5613', '5611', '4931'], state: ['TN', 'MS', 'AR'] }, { userEmail: 't@example.com' } as never);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ naicsCodes: ['5613', '5611', '4931'], states: ['TN', 'MS', 'AR'] }));
    expect((result._meta as { ignored_args: unknown[] }).ignored_args).toEqual([]);
    expect((result._meta as { result_state: string }).result_state).toBe('none_found');
  });
});

describe('result size: summary plus a page of 25, page the rest (Ask Mindy Backend Spec)', () => {
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => standalone(`S${from + i}`));

  it('no limit → asks the query for 25 records, not 50', async () => {
    queryMock.mockResolvedValue({ contracts: many(25), total: 4000, count: 4000, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561320' }, noLookup);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, offset: 0 }));
    expect(r.contracts).toHaveLength(25);
    expect(r._meta.page).toEqual({ offset: 0, limit: 25, returned: 25, total: 4000, has_more: true, next_offset: 25 });
    expect(r._meta.incomplete_reason).toMatch(/records 1-25 of 4000 matching; call again with offset=25/);
  });

  it('offset pages through the matched set; the last page says so', async () => {
    queryMock.mockResolvedValue({ contracts: many(10, 25), total: 35, count: 35, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561320', offset: 25 }, noLookup);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, offset: 25 }));
    expect(r._meta.page).toEqual({ offset: 25, limit: 25, returned: 10, total: 35, has_more: false, next_offset: null });
    expect(r._meta.incomplete_reason).toBeUndefined();
  });

  it('an explicit limit is still honoured (Ask Mindy chat fetches the whole set on purpose)', async () => {
    queryMock.mockResolvedValue({ contracts: many(200), total: 200, count: 200, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561320', limit: 200 }, noLookup);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ limit: 200, offset: 0 }));
    expect(r._meta.page).toMatchObject({ returned: 200, has_more: false, next_offset: null });
  });

  it('a degraded query carries no page (unknown is not a last page)', async () => {
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: true, window: WINDOW });
    const r = await expiringContracts({ naics: '561320', offset: 25 }, noLookup);
    expect(r._meta.page).toBeUndefined();
  });

  it('offset reaches the query through the registry (hosted MCP and chat)', async () => {
    await runMcpTool('get_expiring_contracts', { naics: '561320', offset: 50 }, { userEmail: 't@example.com' } as never);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, offset: 50 }));
  });
});

describe('near-term contracts are counted, not listed first (reported: renewals led by contracts ending tomorrow)', () => {
  it('with no months_min the list starts 3 months out and the near-term count is reported', async () => {
    queryMock.mockImplementation(async (o: { monthsWindow?: number; minMonthsWindow?: number }) =>
      o.monthsWindow === 3
        ? { contracts: [], total: 41, count: 41, duplicates_collapsed: 0, degraded: false, window: WINDOW }
        : { contracts: [standalone('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561110' }, noLookup);
    const listCall = queryMock.mock.calls.find((c) => c[0].monthsWindow !== 3)![0];
    expect(listCall.minMonthsWindow).toBe(3);
    expect(r._meta.near_term).toMatchObject({ months: 3, excluded_count: 41, excluded_count_basis: 'records', include_with: 'months_min=0' });
    expect(r._meta.applied_filters.months_min).toBe(3);
  });
  it('a near-term count Supabase did not return is unknown (null), never the page length or 0', async () => {
    queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
      o.monthsWindow === 3
        ? { contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: false, window: WINDOW }
        : { contracts: [standalone('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561110' }, noLookup);
    expect(r._meta.near_term?.excluded_count).toBeNull();
  });
  it('an EMPTY list is a verified zero only when the near-term count is 0 (partial / not_reported otherwise)', async () => {
    const run = async (near: { count: number | null; degraded: boolean }) => {
      queryMock.mockReset();
      queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
        o.monthsWindow === 3
          ? { contracts: [], total: near.count ?? 0, count: near.count, duplicates_collapsed: 0, degraded: near.degraded, window: WINDOW }
          : { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
      return expiringContracts({ naics: '561110' }, noLookup);
    };
    const positive = await run({ count: 5, degraded: false });
    expect(positive._meta.result_state).toBe('partial');
    expect(positive._meta.incomplete_reason).toMatch(/5 matching record\(s\) end within 3 months/);
    expect((await run({ count: null, degraded: false }))._meta.result_state).toBe('not_reported');
    expect((await run({ count: 0, degraded: true }))._meta.result_state).toBe('not_reported');
    expect((await run({ count: 0, degraded: false }))._meta.result_state).toBeUndefined(); // derived: none_found
  });
  it('with AI hints on, an empty default list with near-term matches never tells the host "none matched"', async () => {
    const prev = process.env.MCP_ENABLE_AI_HINT;
    process.env.MCP_ENABLE_AI_HINT = 'true';
    try {
      for (const count of [5, null]) {
        queryMock.mockReset();
        queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
          o.monthsWindow === 3
            ? { contracts: [], total: count ?? 0, count, duplicates_collapsed: 0, degraded: false, window: WINDOW }
            : { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
        const r = await expiringContracts({ naics: '561110' }, noLookup);
        const hint = JSON.stringify(r._ai_hint);
        expect(hint).not.toMatch(/say none matched rather than inventing/);
        expect(hint).toMatch(/months_min=0/);
      }
    } finally {
      if (prev === undefined) delete process.env.MCP_ENABLE_AI_HINT; else process.env.MCP_ENABLE_AI_HINT = prev;
    }
  });
  it('a page of duplicates with more rows left keeps the paging guidance (the near-term note never overrides it)', async () => {
    queryMock.mockReset();
    queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
      o.monthsWindow === 3
        ? { contracts: [], total: 5, count: 5, duplicates_collapsed: 0, degraded: false, window: WINDOW }
        : { contracts: [], total: 60, count: 60, duplicates_collapsed: 25, degraded: false, window: WINDOW, page_returned: 0, page_consumed: 25 });
    const prev = process.env.MCP_ENABLE_AI_HINT;
    process.env.MCP_ENABLE_AI_HINT = 'true';
    try {
      const r = await expiringContracts({ naics: '561110' }, noLookup);
      expect(r._meta.incomplete_reason ?? '').not.toMatch(/end within 3 months/);
      // An empty page with rows left to read is 'partial' because of the PAGING (never none_found), not the near-term note.
      expect(r._meta.incomplete_reason).toMatch(/call again with offset=25/);
      expect(r._meta.result_state).toBe('partial');
      // The hint pages on; it never tells the host to change the date window.
      expect(JSON.stringify(r._ai_hint)).toMatch(/offset=/);
      expect(JSON.stringify(r._ai_hint)).not.toMatch(/months_min=0 to (list|include)/);
    } finally {
      if (prev === undefined) delete process.env.MCP_ENABLE_AI_HINT; else process.env.MCP_ENABLE_AI_HINT = prev;
    }
  });
  it('#3045 item 1: an EMPTY list page whose own count Supabase did not return is not_reported, never a verified zero', async () => {
    for (const args of [{ naics: '561110', months_min: 0 }, { naics: '561110', months_min: 6 }, { naics: '561110' }, { naics: '561110', months_min: 0, offset: 50 }]) {
      queryMock.mockReset();
      queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
        o.monthsWindow === 3
          ? { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW }
          : { contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: false, window: WINDOW });
      const r = await expiringContracts(args, noLookup);
      expect(r._meta.result_state, JSON.stringify(args)).toBe('not_reported');
      expect(r._meta.total, JSON.stringify(args)).toBeNull();
      const annotated = annotateResultContract(r, args, toolParameters('get_expiring_contracts')) as { _meta: { result_state: string } };
      expect(annotated._meta.result_state, JSON.stringify(args)).toBe('not_reported');
    }
  });
  it('#3045: with AI hints on, an empty page whose own count is unknown never tells the host "none matched"', async () => {
    const prev = process.env.MCP_ENABLE_AI_HINT;
    process.env.MCP_ENABLE_AI_HINT = 'true';
    try {
      for (const args of [{ naics: '561110', months_min: 0 }, { naics: '561110' }]) {
        queryMock.mockReset();
        queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
          o.monthsWindow === 3
            ? { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW }
            : { contracts: [], total: 0, count: null, duplicates_collapsed: 0, degraded: false, window: WINDOW });
        const r = await expiringContracts(args, noLookup);
        const hint = JSON.stringify(r._ai_hint);
        expect(hint, JSON.stringify(args)).not.toMatch(/No expiring contracts matched|say none matched rather than inventing/);
        expect(hint, JSON.stringify(args)).toMatch(/could not be confirmed|not a verified zero/);
      }
    } finally {
      if (prev === undefined) delete process.env.MCP_ENABLE_AI_HINT; else process.env.MCP_ENABLE_AI_HINT = prev;
    }
  });
  it('#3045 item 4: the near-term count query asks for an EXCLUSIVE upper bound (the exact-3-month day is listed)', async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '561110' }, noLookup);
    const countCall = queryMock.mock.calls.find((c) => c[0].monthsWindow === 3)![0];
    expect(countCall.upperExclusive).toBe(true);
    const listCall = queryMock.mock.calls.find((c) => c[0].monthsWindow !== 3)![0];
    expect(listCall.upperExclusive).toBeUndefined();
  });
  it('months_window=0 is unset (the query uses 18): the near-term default still applies', async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '561110', months_window: 0 }, noLookup);
    expect(queryMock.mock.calls.find((c) => c[0].monthsWindow !== 3)![0].minMonthsWindow).toBe(3);
  });
  it('a fractional near-term window (3.5) is a near-term question: no default minimum, no empty window', async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '561110', months_window: 3.5 }, noLookup);
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(queryMock.mock.calls[0][0].minMonthsWindow).toBeUndefined();
  });
  it('the list and the near-term count use ONE clock (no record listed and counted across midnight)', async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    await expiringContracts({ naics: '561110' }, noLookup);
    const [a, b] = queryMock.mock.calls.map((c) => c[0].now);
    expect(a).toBeInstanceOf(Date);
    expect(a).toBe(b);
  });
  it('under a competition intent (max_offers) the near-term count is null: the count cannot apply that filter', async () => {
    queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
      o.monthsWindow === 3
        ? { contracts: [], total: 41, count: 41, duplicates_collapsed: 0, degraded: false, window: WINDOW }
        : { contracts: [standalone('A')], total: 1, count: 1, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561110', max_offers: 2 }, { ...noLookup, competition: { lookup: async () => null } });
    expect(r._meta.near_term?.excluded_count).toBeNull();
  });
  it('a failed near-term count is unknown (null), never 0', async () => {
    queryMock.mockImplementation(async (o: { monthsWindow?: number }) =>
      o.monthsWindow === 3
        ? { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: true, window: WINDOW }
        : { contracts: [], total: 0, count: 0, duplicates_collapsed: 0, degraded: false, window: WINDOW });
    const r = await expiringContracts({ naics: '561110' }, noLookup);
    expect(r._meta.near_term?.excluded_count).toBeNull();
  });
  it('months_min (0 included) or a near-term-only window is obeyed with no default', async () => {
    for (const input of [{ months_min: 0 }, { months_window: 2 }]) {
      queryMock.mockClear();
      const r = await expiringContracts({ naics: '561110', ...input }, noLookup);
      expect(queryMock).toHaveBeenCalledTimes(1);
      expect(queryMock.mock.calls[0][0].minMonthsWindow).toBe(input.months_min);
      expect(r._meta.near_term).toBeUndefined();
    }
  });
});
