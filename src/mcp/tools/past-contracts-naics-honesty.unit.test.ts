/**
 * Honesty contract for unusable or partially-unusable NAICS filters on USASpending MCP tools.
 *
 * Regression check (fails on commit b80561c62):
 *   1. If EVERY supplied NAICS code is unusable (e.g. "999", "R425", ","), returning 0 awards with
 *      `degraded: false` and no filter disclosure reads as a settled zero (`result_state: "none_found"`)
 *      and bills as `billable_no_result` even though USASpending was never queried.
 *   2. If a bad NAICS code is MIXED with a good one (e.g. "238, 999" or "541512, R425"), silently
 *      dropping the bad code hides that part of the requested filter was never searched.
 *   3. `get_recipient_annual_obligations` must return `total: null, amount_status: "unresolved"`
 *      (never `total: 0, amount_status: "zero"`) for an unusable NAICS, and never bill.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchAwardsByLocation } from '@/lib/usaspending/awards-search';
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

afterEach(() => {
  vi.restoreAllMocks();
});

function awardRow(id: string, naics: string) {
  return {
    'Award ID': id,
    'Recipient Name': 'ACME BUILDERS LLC',
    'Recipient UEI': 'ABCDEF123456',
    'Award Amount': 250000,
    Description: 'Specialty trade work',
    'Start Date': '2024-01-01',
    'End Date': '2024-12-31',
    'Awarding Agency': 'Department of Defense',
    'Awarding Sub Agency': 'Department of the Navy',
    'Awarding Office': 'NAVFAC',
    'NAICS Code': naics,
    'NAICS Description': 'Specialty trade',
    'Product or Service Code': 'Z2AA',
    'Product or Service Code Description': 'Repair',
    'Contract Award Type': 'DEFINITIVE CONTRACT',
    'Recipient State Code': 'FL',
    'Place of Performance State Code': 'FL',
    generated_internal_id: `CONT_AWD_${id}`,
  };
}

describe('USASpending NAICS honesty — all-unusable and mixed good+bad codes (fails on b80561c62)', () => {
  it('searchAwardsByLocation exposes naicsFilter.notQueried + unresolved when every NAICS is unusable', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const r = await searchAwardsByLocation({ naics: '999, R425', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(r.naicsFilter).toEqual({
      requested: '999, R425',
      applied: [],
      unresolved: ['999', 'R425'],
      notQueried: true,
    });
  });

  it('searchAwardsByLocation names dropped bad codes alongside applied codes when mixed', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('spending_by_award_count')) {
        return new Response(JSON.stringify({ results: { contracts: 1 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [awardRow('N0018924C0001', '238120')], page_metadata: { hasNext: false } }), { status: 200 });
    });

    const r = await searchAwardsByLocation({ naics: '238, 999', state: 'FL' });
    expect(r.awards).toHaveLength(1);
    expect(r.naicsFilter).toEqual({
      requested: '238, 999',
      applied: ['2381', '2382', '2383', '2389'],
      unresolved: ['999'],
      expandedFrom: [{ requested: '238', expandedTo: ['2381', '2382', '2383', '2389'] }],
    });
  });

  it('search_past_contracts does NOT treat all-unusable NAICS ("999" or ",") as a settled zero (filter_not_applied, non-billable refusal)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const r = await searchPastContracts({ naics: '999', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(r._meta.requests_fired).toBe(0);
    expect(r._meta.result_state).toBe('filter_not_applied');
    expect(r._meta.validation_error).toBe('invalid_naics');
    expect(r._meta.unresolved_naics).toEqual(['999']);
    expect(r._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    expect(r._meta.applied_filters).not.toHaveProperty('naics');
    expect(r._meta.incomplete_reason).toContain('999');

    annotateResultContract(r, { naics: '999', state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
    expect(r._meta.result_state).toBe('filter_not_applied');
    expect(isVerifiedNone(r._meta)).toBe(false);
    expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
    expect(classifyCallOutcome(r).outcome).toBe('refused');

    // Separator-only input (",") must also name the bad token (no blank holes) and refuse without billing
    const sep = await searchPastContracts({ naics: ',', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(sep._meta.result_state).toBe('filter_not_applied');
    expect(sep._meta.unresolved_naics).toEqual([',']);
    expect(sep._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: ',' }),
    ]);
    expect(classifyBillingOutcome(sep)).toBe('nonbillable_invalid_input');
    expect(classifyCallOutcome(sep).outcome).toBe('refused');
  });

  it('search_past_contracts names dropped bad NAICS in mixed input (partial when rows return, filter_not_applied when 0 return, unavailable when degraded)', async () => {
    // 1) Mixed input WITH results -> result_state 'partial', ignored_args names '999', billable_success
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('spending_by_award_count')) {
        return new Response(JSON.stringify({ results: { contracts: 1 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [awardRow('N0018924C0001', '238120')], page_metadata: { hasNext: false } }), { status: 200 });
    });

    const withRows = await searchPastContracts({ naics: '238, 999', state: 'FL', state_scope: 'pop' });
    expect(withRows.awards).toHaveLength(1);
    expect(withRows._meta.result_state).toBe('partial');
    expect(withRows._meta.unresolved_naics).toEqual(['999']);
    expect(withRows._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    expect(withRows._meta.applied_filters?.naics).toBe('2381, 2382, 2383, 2389');
    expect(withRows._meta.incomplete_reason).toContain('999');
    expect(classifyBillingOutcome(withRows)).toBe('billable_success');

    // ChatGPT projection must preserve unresolved_naics and incomplete_reason
    const projectedPast = projectChatgptResult('search_past_contracts', withRows as unknown as Record<string, unknown>);
    expect((projectedPast._meta as Record<string, unknown>).unresolved_naics).toEqual(['999']);
    expect(String((projectedPast._meta as Record<string, unknown>).incomplete_reason)).toContain('999');

    // 2) Mixed input with ZERO results -> result_state 'filter_not_applied' (never 'none_found')
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('spending_by_award_count')) {
        return new Response(JSON.stringify({ results: { contracts: 0 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    const zeroRows = await searchPastContracts({ naics: '541512, R425', state: 'FL', state_scope: 'pop' });
    expect(zeroRows.awards).toHaveLength(0);
    expect(zeroRows._meta.result_state).toBe('filter_not_applied');
    expect(zeroRows._meta.unresolved_naics).toEqual(['R425']);
    expect(zeroRows._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: 'R425' }),
    ]);
    annotateResultContract(zeroRows, { naics: '541512, R425', state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
    expect(isVerifiedNone(zeroRows._meta)).toBe(false);
    expect(zeroRows._meta.result_state).toBe('filter_not_applied');

    // 3) Mixed input + upstream 503 outage -> must stay 'unavailable' and nonbillable_system_failure
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('upstream outage', { status: 503 }));
    const outage = await searchPastContracts({ naics: '238, 999', state: 'FL', state_scope: 'pop' });
    expect(outage._meta.degraded).toBe(true);
    expect(outage._meta.unresolved_naics).toEqual(['999']);
    expect(outage._meta.incomplete_reason).toBeUndefined();
    annotateResultContract(outage, { naics: '238, 999', state: 'FL' }, { properties: { naics: { type: 'string' }, state: { type: 'string' } } });
    expect(outage._meta.result_state).toBe('unavailable');
    expect(classifyBillingOutcome(outage)).toBe('nonbillable_system_failure');
  });

  it('search_idv_contracts surfaces all-unusable, separator-only, and mixed NAICS in _meta (never settled empty)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const allBad = await idvContracts({ naics: '999' });
    expect(spy).not.toHaveBeenCalled();
    expect(allBad.has_next_page).toBeNull();
    expect(allBad._meta.result_state).toBe('filter_not_applied');
    expect(allBad._meta.validation_error).toBe('invalid_naics');
    expect(allBad._meta.unresolved_naics).toEqual(['999']);
    expect(allBad._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    annotateResultContract(allBad, { naics: '999' }, { properties: { naics: { type: 'string' } } });
    expect(isVerifiedNone(allBad._meta)).toBe(false);
    expect(classifyBillingOutcome(allBad)).toBe('nonbillable_invalid_input');
    expect(classifyCallOutcome(allBad).outcome).toBe('refused');

    const sep = await idvContracts({ naics: ',' });
    expect(spy).not.toHaveBeenCalled();
    expect(sep._meta.unresolved_naics).toEqual([',']);
    expect(sep._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: ',' }),
    ]);
    expect(classifyBillingOutcome(sep)).toBe('nonbillable_invalid_input');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [awardRow('GS35F0001A', '236220')], page_metadata: { hasNext: false } }), { status: 200 }),
    );
    const mixed = await idvContracts({ naics: '236, 999' });
    expect(mixed.contracts).toHaveLength(1);
    expect(mixed._meta.result_state).toBe('partial');
    expect(mixed._meta.unresolved_naics).toEqual(['999']);
    expect(mixed._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    expect(classifyBillingOutcome(mixed)).toBe('billable_success');

    const projectedIdv = projectChatgptResult('search_idv_contracts', mixed as unknown as Record<string, unknown>);
    expect((projectedIdv._meta as Record<string, unknown>).unresolved_naics).toEqual(['999']);
    expect(String((projectedIdv._meta as Record<string, unknown>).incomplete_reason)).toContain('999');

    // Mixed input with 0 IDVs returned -> filter_not_applied (never verified none)
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 }),
    );
    const mixedZero = await idvContracts({ naics: '236, 999' });
    expect(mixedZero.contracts).toHaveLength(0);
    expect(mixedZero._meta.result_state).toBe('filter_not_applied');
    annotateResultContract(mixedZero, { naics: '236, 999' }, { properties: { naics: { type: 'string' } } });
    expect(isVerifiedNone(mixedZero._meta)).toBe(false);
  });

  it('getRecipientAnnualObligations returns unresolved/null (never measured $0) for an unusable NAICS without external calls', async () => {
    const bqSpy = vi.fn(async () => { throw new Error('should not query warehouse'); });
    const fetchSpy = vi.fn(async () => { throw new Error('should not call USASpending'); });
    const deps: AnnualObligationsDeps = {
      now: () => FIXED_NOW,
      bq: bqSpy as unknown as AnnualObligationsDeps['bq'],
      fetch: fetchSpy as unknown as typeof fetch,
    };

    const r = await getRecipientAnnualObligations({ recipient: 'ABCDEF123456', fromFy: 2024, toFy: 2024, naics: '999' }, deps);
    expect(bqSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.amount_status).toBe('unresolved');
    expect(r.total).toBeNull();
    expect(r.invalid_naics).toBe('999');
  });

  it('get_recipient_annual_obligations MCP tool refuses unusable NAICS with filter_not_applied, null total, and nonbillable_invalid_input', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const r = await getAnnualObligations({ recipient: 'ABCDEF123456', from_fy: 2024, to_fy: 2024, naics: '999' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.amount_status).toBe('unresolved');
    expect(r.total).toBeNull();
    expect(r._meta.result_state).toBe('filter_not_applied');
    expect(r._meta.validation_error).toBe('invalid_naics');
    expect(r._meta.unresolved_naics).toEqual(['999']);
    expect(r._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    annotateResultContract(r, { recipient: 'ABCDEF123456', naics: '999' }, { properties: { recipient: { type: 'string' }, naics: { type: 'string' } } });
    expect(isVerifiedNone(r._meta)).toBe(false);
    expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
    expect(classifyCallOutcome(r).outcome).toBe('refused');
  });

  it('get_naics_spending_by_year surfaces all-bad, separator-only, mixed, bad-state, and degraded NAICS honestly with billing outcomes', async () => {
    // 1) All-unusable "999" -> filter_not_applied, nonbillable_invalid_input, never settled empty
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const allBad = await naicsSpendingByYear({ naics: '999', from_fy: 2024, to_fy: 2024 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(allBad.invalid_naics).toEqual(['999']);
    expect(allBad._meta.result_state).toBe('filter_not_applied');
    expect(allBad._meta.unresolved_naics).toEqual(['999']);
    expect(allBad._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    annotateResultContract(allBad, { naics: '999' }, { properties: { naics: { type: 'string' } } });
    expect(isVerifiedNone(allBad._meta)).toBe(false);
    expect(classifyBillingOutcome(allBad)).toBe('nonbillable_invalid_input');

    // 2) Separator-only "," -> filter_not_applied, nonbillable_invalid_input
    const sep = await naicsSpendingByYear({ naics: ',', from_fy: 2024, to_fy: 2024 });
    expect(sep._meta.result_state).toBe('filter_not_applied');
    expect(sep._meta.unresolved_naics).toEqual([',']);
    expect(classifyBillingOutcome(sep)).toBe('nonbillable_invalid_input');

    // 3) Mixed "238, 999" with results -> partial, names '999', billable_success
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [{ aggregated_amount: 1000, time_period: { fiscal_year: '2024' } }] }), { status: 200 }),
    );
    const mixed = await naicsSpendingByYear({ naics: '238, 999', from_fy: 2024, to_fy: 2024 });
    expect(mixed.invalid_naics).toEqual(['999']);
    expect(mixed._meta.result_state).toBe('partial');
    expect(mixed._meta.unresolved_naics).toEqual(['999']);
    expect(mixed._meta.ignored_args).toEqual([
      expect.objectContaining({ arg: 'naics', reason: 'invalid_value', value: '999' }),
    ]);
    expect(mixed._meta.incomplete_reason).toContain('999');
    expect(classifyBillingOutcome(mixed)).toBe('billable_success');

    // 4) Mixed "238, 999" + invalid state "Narnia" -> must NOT claim "results cover 238 only"
    const badState = await naicsSpendingByYear({ naics: '238, 999', state: 'Narnia', from_fy: 2024, to_fy: 2024 });
    expect(badState._meta.result_state).toBe('filter_not_applied');
    expect(badState._meta.incomplete_reason).not.toContain('results cover');
    expect(classifyBillingOutcome(badState)).toBe('nonbillable_invalid_input');

    // 5) Mixed "238, 999" + upstream 503 -> unavailable, nonbillable_system_failure, never claims "results cover"
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('upstream outage', { status: 503 }));
    const degraded = await naicsSpendingByYear({ naics: '238, 999', from_fy: 2024, to_fy: 2024 });
    expect(degraded._meta.degraded).toBe(true);
    expect(degraded._meta.incomplete_reason).toBeUndefined();
    expect(degraded._meta.ignored_args?.[0]?.detail).not.toContain('results cover');
    annotateResultContract(degraded, { naics: '238, 999' }, { properties: { naics: { type: 'string' } } });
    expect(degraded._meta.result_state).toBe('unavailable');
    expect(classifyBillingOutcome(degraded)).toBe('nonbillable_system_failure');
  });

  it('computeCompetitionDepth names unusable/dropped NAICS codes in note', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const allBad = await computeCompetitionDepth('DEPT OF DEFENSE', 20, { naics: '999' });
    expect(spy).not.toHaveBeenCalled();
    expect(allBad.grounded).toBe(false);
    expect(allBad.note).toContain('Search was not run');
    expect(allBad.note).toContain('999');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    const mixedEmpty = await computeCompetitionDepth('DEPT OF DEFENSE', 20, { naics: '238, 999' });
    expect(mixedEmpty.grounded).toBe(false);
    expect(mixedEmpty.note).toContain('999');
    expect(mixedEmpty.note).toContain('was not applied');
  });
});
