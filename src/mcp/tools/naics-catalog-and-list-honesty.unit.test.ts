/**
 * Regression checks for two gaps on commit 9dda8028d (PR #3676):
 *   1. `get_recipient_annual_obligations` refused any NAICS list ("541512,541511" valid,
 *      "238,999" mixed) instead of running the usable codes on both warehouse and live paths
 *      and naming only the dropped ones.
 *   2. Unrecognized 4- and 6-digit codes ("9999", "999999", "541510") returned settled zero
 *      and billed `billable_no_result`. They must NOT be refused up front (catalog may miss a
 *      retired older code), but when a search succeeds with zero results and the code is not
 *      in the NAICS catalog, every changed tool must say it is not recognized, name it, and
 *      not charge. A real catalog code with zero results must stay a normal settled zero.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchPastContracts } from '@/mcp/tools/past-contracts';
import { idvContracts } from '@/mcp/tools/idv-contracts';
import { getAnnualObligations } from '@/mcp/tools/annual-obligations';
import { naicsSpendingByYear } from '@/mcp/tools/naics-spending-by-year';
import { getRecipientAnnualObligations, type AnnualObligationsDeps } from '@/lib/usaspending/annual-obligations';
import { computeCompetitionDepth } from '@/lib/analytics/competition-depth';
import { annotateResultContract, isVerifiedNone } from '@/lib/mcp/result-contract';
import { classifyBillingOutcome } from '@/lib/mcp/credit-integrity';
import { classifyCallOutcome } from '@/lib/mcp/call-outcome';
import { projectChatgptResult } from '@/lib/mcp/chatgpt-profile';

const FIXED_NOW = new Date('2025-05-15T00:00:00Z');
const COLE = { id: 'abc-P', name: 'ACME CORP', uei: 'ABCDEF123456', recipient_level: 'P' };

afterEach(() => {
  vi.restoreAllMocks();
});

function awardRow(id: string, naics: string) {
  return {
    'Award ID': id,
    'Recipient Name': 'ACME BUILDERS LLC',
    'Recipient UEI': 'ABCDEF123456',
    'Award Amount': 250000,
    Description: 'Historical contract work',
    'Start Date': '2024-01-01',
    'End Date': '2024-12-31',
    'Awarding Agency': 'Department of Defense',
    'Awarding Sub Agency': 'Department of the Navy',
    'Awarding Office': 'NAVFAC',
    'NAICS Code': naics,
    'NAICS Description': 'Historical NAICS',
    'Product or Service Code': 'Z2AA',
    'Product or Service Code Description': 'Repair',
    'Contract Award Type': 'DEFINITIVE CONTRACT',
    'Recipient State Code': 'FL',
    'Place of Performance State Code': 'FL',
    generated_internal_id: `CONT_AWD_${id}`,
  };
}

describe('Gap 1: get_recipient_annual_obligations runs multi-NAICS lists on warehouse + live and names only dropped codes (fails on 9dda8028d)', () => {
  it('runs "541512,541511" (both valid) on both warehouse and live paths without refusal', async () => {
    // 1) Warehouse path
    const bqCalls: Array<{ query: string; params?: Record<string, unknown> }> = [];
    const warehouseDeps: AnnualObligationsDeps = {
      now: () => FIXED_NOW,
      bq: vi.fn(async (q) => {
        bqCalls.push(q);
        if (q.query.includes('parent_uei = @p')) return [{ uei: 'ABCDEF123456' }];
        return [{ fiscal_year: 2024, obligated: 1_500_000, dod_obligated: 0 }];
      }) as unknown as AnnualObligationsDeps['bq'],
      fetch: vi.fn(async (url: string | URL | Request) => {
        if (String(url).endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as unknown as typeof fetch,
    };

    const wh = await getRecipientAnnualObligations(
      { recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '541512,541511' },
      warehouseDeps,
    );
    expect(wh.source).toBe('warehouse');
    expect(wh.amount_status).toBe('positive');
    expect(wh.total).toBe(1_500_000);
    expect(wh.invalid_naics).toBeUndefined();
    const moneySql = bqCalls.find((c) => c.query.includes('naics_prefixes'));
    expect(moneySql).toBeDefined();
    expect(moneySql?.params?.naics_prefixes).toEqual(['541512', '541511']);

    // 2) Live path (warehouse unavailable)
    const liveFilters: Array<Record<string, unknown>> = [];
    const liveDeps: AnnualObligationsDeps = {
      now: () => FIXED_NOW,
      bq: vi.fn(async () => { throw new Error('warehouse offline'); }) as unknown as AnnualObligationsDeps['bq'],
      fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
        if (u.includes('/recipient/children/')) return new Response(JSON.stringify([{ uei: 'ABCDEF123456' }]), { status: 200 });
        liveFilters.push(JSON.parse(String(init?.body ?? '{}')).filters);
        return new Response(JSON.stringify({ results: [{ time_period: { fiscal_year: '2024' }, aggregated_amount: 1_500_000 }] }), { status: 200 });
      }) as unknown as typeof fetch,
    };

    const live = await getRecipientAnnualObligations(
      { recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '541512,541511' },
      liveDeps,
    );
    expect(live.source).toBe('usaspending_live');
    expect(live.amount_status).toBe('positive');
    expect(live.total).toBe(1_500_000);
    expect(live.invalid_naics).toBeUndefined();
    expect(liveFilters[0]?.naics_codes).toEqual({ require: ['541512', '541511'] });
  });

  it('runs "238,999" (mixed) on both warehouse and live paths and names ONLY "999" as dropped', async () => {
    // 1) Warehouse path
    const bqCalls: Array<{ query: string; params?: Record<string, unknown> }> = [];
    const warehouseDeps: AnnualObligationsDeps = {
      now: () => FIXED_NOW,
      bq: vi.fn(async (q) => {
        bqCalls.push(q);
        if (q.query.includes('parent_uei = @p')) return [{ uei: 'ABCDEF123456' }];
        return [{ fiscal_year: 2024, obligated: 500_000, dod_obligated: 0 }];
      }) as unknown as AnnualObligationsDeps['bq'],
      fetch: vi.fn(async (url: string | URL | Request) => {
        if (String(url).endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as unknown as typeof fetch,
    };

    const wh = await getRecipientAnnualObligations(
      { recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '238,999' },
      warehouseDeps,
    );
    expect(wh.source).toBe('warehouse');
    expect(wh.amount_status).toBe('positive');
    expect(wh.total).toBe(500_000);
    expect(wh.invalid_naics).toBeUndefined();
    expect(wh.naicsFilter).toEqual({
      requested: '238,999',
      applied: ['2381', '2382', '2383', '2389'],
      unresolved: ['999'],
    });
    const moneySql = bqCalls.find((c) => c.query.includes('naics_prefixes'));
    expect(moneySql?.params?.naics_prefixes).toEqual(['2381', '2382', '2383', '2389']);

    // 2) Live path via MCP tool `getAnnualObligations` (agency filter forces live path without BigQuery)
    const liveFilters: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
      if (u.includes('/recipient/children/')) return new Response(JSON.stringify([{ uei: 'ABCDEF123456' }]), { status: 200 });
      liveFilters.push(JSON.parse(String(init?.body ?? '{}')).filters);
      return new Response(JSON.stringify({ results: [{ time_period: { fiscal_year: '2024' }, aggregated_amount: 500_000 }] }), { status: 200 });
    });

    const mcp = await getAnnualObligations({
      recipient: 'ABCDEF123456',
      from_fy: 2024,
      to_fy: 2024,
      naics: '238,999',
      agency: 'Department of Defense',
    });
    expect(mcp.amount_status).toBe('positive');
    expect(mcp.total).toBe(500_000);
    expect(liveFilters[0]?.naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389'] });
    expect(mcp._meta.result_state).toBe('partial');
    expect(mcp._meta.validation_error).toBeUndefined();
    expect(mcp._meta.unresolved_naics).toEqual(['999']);
    expect(mcp._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    expect(mcp._meta.incomplete_reason).toContain('999');
    expect(classifyBillingOutcome(mcp)).toBe('billable_success');
  });
});

describe('Gap 2: Unrecognized 4-/6-digit NAICS returning zero is named and never charged; real catalog zero stays normal zero (fails on 9dda8028d)', () => {
  it('search_past_contracts runs "9999", "999999", "541510" (not refused up front), names unrecognized on 0 awards without billing, keeps real "541512" zero billable, and keeps retired hit grounded', async () => {
    for (const code of ['9999', '999999', '541510']) {
      vi.restoreAllMocks();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        if (String(url).includes('spending_by_award_count')) {
          return new Response(JSON.stringify({ results: { contracts: 0 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
      });

      const r = await searchPastContracts({ naics: code, state: 'FL', state_scope: 'pop' });
      expect(fetchSpy).toHaveBeenCalled(); // NOT refused up front
      expect(r.awards).toHaveLength(0);
      expect(r._meta.result_state).toBe('filter_not_applied');
      expect(r._meta.validation_error).toBe('unrecognized_naics');
      expect(r._meta.unresolved_naics).toEqual([code]);
      expect(r._meta.ignored_args).toEqual([
        expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: code }),
      ]);
      expect(r._meta.incomplete_reason).toMatch(/not recognized/i);
      expect(r._meta.incomplete_reason).toContain(code);

      annotateResultContract(r, { naics: code, state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
      expect(isVerifiedNone(r._meta)).toBe(false);
      expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
      expect(classifyCallOutcome(r).outcome).toBe('refused');

      const projected = projectChatgptResult('search_past_contracts', r as unknown as Record<string, unknown>);
      expect((projected._meta as Record<string, unknown>).validation_error).toBe('unrecognized_naics');
      expect((projected._meta as Record<string, unknown>).unresolved_naics).toEqual([code]);
    }

    // Real catalog code with zero awards must stay a normal settled zero and billable_no_result
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('spending_by_award_count')) {
        return new Response(JSON.stringify({ results: { contracts: 0 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });
    const realZero = await searchPastContracts({ naics: '541512', state: 'FL', state_scope: 'pop' });
    expect(realZero._meta.validation_error).toBeUndefined();
    expect(realZero._meta.unresolved_naics).toBeUndefined();
    annotateResultContract(realZero, { naics: '541512', state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
    expect(realZero._meta.result_state).toBe('none_found');
    expect(isVerifiedNone(realZero._meta)).toBe(true);
    expect(classifyBillingOutcome(realZero)).toBe('billable_no_result');
    expect(classifyCallOutcome(realZero).outcome).toBe('no_result');

    // Retired/non-catalog code that DOES return awards must succeed normally
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('spending_by_award_count')) {
        return new Response(JSON.stringify({ results: { contracts: 1 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [awardRow('N0018924C0099', '541510')], page_metadata: { hasNext: false } }), { status: 200 });
    });
    const retiredHit = await searchPastContracts({ naics: '541510', state: 'FL', state_scope: 'pop' });
    expect(retiredHit.awards).toHaveLength(1);
    expect(retiredHit._meta.validation_error).toBeUndefined();
    expect(retiredHit._meta.unresolved_naics).toBeUndefined();
    expect(classifyBillingOutcome(retiredHit)).toBe('billable_success');
    expect(classifyCallOutcome(retiredHit).outcome).toBe('grounded');
  });

  it('search_idv_contracts runs unrecognized 4-/6-digit codes, names them on 0 results without billing, and keeps real catalog zero billable', async () => {
    for (const code of ['9999', '999999', '541510']) {
      vi.restoreAllMocks();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 }),
      );
      const r = await idvContracts({ naics: code, state: 'FL' });
      expect(fetchSpy).toHaveBeenCalled();
      expect(r._meta.result_state).toBe('filter_not_applied');
      expect(r._meta.validation_error).toBe('unrecognized_naics');
      expect(r._meta.unresolved_naics).toEqual([code]);
      expect(r._meta.incomplete_reason).toMatch(/not recognized/i);
      expect(r._meta.incomplete_reason).toContain(code);
      annotateResultContract(r, { naics: code, state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
      expect(isVerifiedNone(r._meta)).toBe(false);
      expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
      expect(classifyCallOutcome(r).outcome).toBe('refused');
    }

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 }),
    );
    const realZero = await idvContracts({ naics: '541512', state: 'FL' });
    expect(realZero._meta.validation_error).toBeUndefined();
    annotateResultContract(realZero, { naics: '541512', state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
    expect(realZero._meta.result_state).toBe('none_found');
    expect(classifyBillingOutcome(realZero)).toBe('billable_no_result');
  });

  it('get_recipient_annual_obligations runs unrecognized 4-/6-digit codes, returns null/unresolved without billing on $0, and keeps real catalog $0 as zero', async () => {
    // 1) Warehouse path with unrecognized "541510" returning 0 -> unresolved / null
    const whDeps: AnnualObligationsDeps = {
      now: () => FIXED_NOW,
      bq: vi.fn(async (q) => {
        if (q.query.includes('parent_uei = @p')) return [{ uei: 'ABCDEF123456' }];
        return [];
      }) as unknown as AnnualObligationsDeps['bq'],
      fetch: vi.fn(async (url: string | URL | Request) => {
        if (String(url).endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as unknown as typeof fetch,
    };
    const whBad = await getRecipientAnnualObligations(
      { recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '541510' },
      whDeps,
    );
    expect(whBad.amount_status).toBe('unresolved');
    expect(whBad.total).toBeNull();
    expect(whBad.unrecognized_naics).toEqual(['541510']);

    // Real catalog code "541512" returning 0 -> normal measured zero
    const whRealZero = await getRecipientAnnualObligations(
      { recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '541512' },
      whDeps,
    );
    expect(whRealZero.amount_status).toBe('zero');
    expect(whRealZero.total).toBe(0);
    expect(whRealZero.unrecognized_naics).toBeUndefined();

    // 2) Live MCP tool path with unrecognized "9999", "999999", "541510" returning $0 -> null, unresolved, nonbillable
    for (const code of ['9999', '999999', '541510']) {
      vi.restoreAllMocks();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
        if (u.includes('/recipient/children/')) return new Response(JSON.stringify([{ uei: 'ABCDEF123456' }]), { status: 200 });
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      });
      const r = await getAnnualObligations({
        recipient: 'ABCDEF123456',
        from_fy: 2024,
        to_fy: 2024,
        naics: code,
        agency: 'Department of Defense',
      });
      expect(fetchSpy).toHaveBeenCalled();
      expect(r.amount_status).toBe('unresolved');
      expect(r.total).toBeNull();
      expect(r._meta.result_state).toBe('filter_not_applied');
      expect(r._meta.validation_error).toBe('unrecognized_naics');
      expect(r._meta.unresolved_naics).toEqual([code]);
      expect(r._meta.incomplete_reason).toMatch(/not recognized/i);
      expect(r._meta.incomplete_reason).toContain(code);
      expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
      expect(classifyCallOutcome(r).outcome).toBe('refused');
    }

    // Real catalog code "541512" on live MCP tool returning $0 -> normal measured zero, billable_no_result
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith('/recipient/')) return new Response(JSON.stringify({ results: [COLE] }), { status: 200 });
      if (u.includes('/recipient/children/')) return new Response(JSON.stringify([{ uei: 'ABCDEF123456' }]), { status: 200 });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });
    const mcpRealZero = await getAnnualObligations({
      recipient: 'ABCDEF123456',
      from_fy: 2024,
      to_fy: 2024,
      naics: '541512',
      agency: 'Department of Defense',
    });
    expect(mcpRealZero.amount_status).toBe('zero');
    expect(mcpRealZero.total).toBe(0);
    expect(mcpRealZero._meta.validation_error).toBeUndefined();
    expect(classifyBillingOutcome(mcpRealZero)).toBe('billable_no_result');
  });

  it('get_naics_spending_by_year runs unrecognized 4-/6-digit codes, returns null/refused without billing on $0, keeps real catalog $0 billable, and keeps retired hit grounded', async () => {
    for (const code of ['9999', '999999', '541510']) {
      vi.restoreAllMocks();
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        new Response(JSON.stringify({ results: [] }), { status: 200 }),
      );
      const r = await naicsSpendingByYear({ naics: code, from_fy: 2024, to_fy: 2024 });
      expect(fetchSpy).toHaveBeenCalled();
      expect(r.totals.total_obligated).toBeNull();
      expect(r._meta.result_state).toBe('filter_not_applied');
      expect(r._meta.validation_error).toContain(code);
      expect(r._meta.unresolved_naics).toEqual([code]);
      expect(r._meta.incomplete_reason).toMatch(/not recognized/i);
      expect(r._meta.incomplete_reason).toContain(code);
      annotateResultContract(r, { naics: code }, { properties: { naics: { type: 'string' } } });
      expect(isVerifiedNone(r._meta)).toBe(false);
      expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
      expect(classifyCallOutcome(r).outcome).toBe('refused');
    }

    // Real catalog code "541512" with $0 stays a normal settled zero
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const realZero = await naicsSpendingByYear({ naics: '541512', from_fy: 2024, to_fy: 2024 });
    expect(realZero.totals.total_obligated).toBe(0);
    expect(realZero._meta.validation_error).toBeUndefined();
    expect(classifyBillingOutcome(realZero)).toBe('billable_no_result');

    // Retired non-catalog code "541510" with real spending succeeds normally
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [{ aggregated_amount: 1000, time_period: { fiscal_year: '2024' } }] }), { status: 200 }),
    );
    const retiredHit = await naicsSpendingByYear({ naics: '541510', from_fy: 2024, to_fy: 2024 });
    expect(retiredHit.totals.total_obligated).toBe(1000);
    expect(retiredHit._meta.validation_error).toBeUndefined();
    expect(classifyBillingOutcome(retiredHit)).toBe('billable_success');
  });

  it('computeCompetitionDepth runs unrecognized 4-/6-digit codes and names them in note on 0 awards while keeping real catalog zero normal', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const unrec = await computeCompetitionDepth('DEPT OF DEFENSE', 20, { naics: '541510' });
    expect(fetchSpy).toHaveBeenCalled();
    expect(unrec.grounded).toBe(false);
    expect(unrec.note).toMatch(/not recognized/i);
    expect(unrec.note).toContain('541510');

    const realZero = await computeCompetitionDepth('DEPT OF DEFENSE', 20, { naics: '541512' });
    expect(realZero.grounded).toBe(false);
    expect(realZero.note).toContain('No recent awards found');
    expect(realZero.note).not.toMatch(/not recognized/i);
  });
});
