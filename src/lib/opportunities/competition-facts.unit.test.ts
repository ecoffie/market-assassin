import { describe, it, expect, vi, afterEach } from 'vitest';
import { setAsideAllowed } from '@/mcp/tools/expiring-contracts';
import { classifyCompetition, competitionCacheKey, competitionFactsFor, competitionCounts, fetchAwardCompetition, awardRecordFacts, orderFairOpportunity, toGeneratedAwardId, pickUniqueAward, searchPiidHits, compactCompetition, mergeParentVehicleFacts, applyParentVehicleFallback } from './competition-facts';

// Field values copied from the live USASpending award records (2026-11-16).
const GULFSTREAM_GOODWILL = { // W912EP22C0005 — the $15.4M row the FL answer called "Full and open"
  extent_competed: 'C', extent_competed_description: 'NOT COMPETED', type_set_aside_description: 'NO SET ASIDE USED.',
  other_than_full_and_open_description: 'ONLY ONE SOURCE-OTHER (FAR 6.302-1 OTHER)', number_of_offers_received: '1',
  business_categories: ['AbilityOne Program Participant', 'Nonprofit Organization'],
};
const GENCO = { // 70B02C23P00000103
  extent_competed: 'B', extent_competed_description: 'NOT AVAILABLE FOR COMPETITION', type_set_aside_description: '8(A) SOLE SOURCE',
  other_than_full_and_open_description: 'AUTHORIZED BY STATUTE (FAR 6.302-5(A)(2)(I))', number_of_offers_received: '1', business_categories: [],
};
const COMPETED_SB = {
  extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', type_set_aside_description: 'SMALL BUSINESS SET ASIDE - TOTAL',
  number_of_offers_received: '4', business_categories: ['Small Business'],
};

describe('classifyCompetition — every fact traces to the award record', () => {
  it('AbilityOne holder, not competed → restricted, labelled, never "Full and open"', () => {
    const f = classifyCompetition(GULFSTREAM_GOODWILL);
    expect(f).toMatchObject({ class: 'not_competed', label: 'Not competed · AbilityOne', abilityone_holder: true, set_aside: null, offers_received: 1 });
    expect(f.detail).toMatch(/not competed/i);
    expect(f.detail).toMatch(/AbilityOne Program participant/);
    expect(f.detail).not.toMatch(/cannot|can't|never/i); // describes the current award, not the follow-on
  });
  it('8(a) sole source → restricted with its own label', () => {
    expect(classifyCompetition(GENCO)).toMatchObject({ class: 'not_competed', label: '8(a) sole source', abilityone_holder: false });
  });
  it('competed small-business set-aside → competed, short label, offers stated', () => {
    const f = classifyCompetition(COMPETED_SB);
    expect(f).toMatchObject({ class: 'competed', label: 'Competed · SB set-aside', offers_received: 4 });
    expect(f.detail).toMatch(/4 offers were received/);
  });
  it('no record, empty fields or an unknown code → unknown, never competed', () => {
    expect(classifyCompetition(null).class).toBe('unknown');
    expect(classifyCompetition({}).class).toBe('unknown');
    expect(classifyCompetition({ extent_competed: 'ZZ' }).class).toBe('unknown');
    expect(classifyCompetition({ extent_competed: null, type_set_aside_description: 'NO SET ASIDE USED.' }).label).toBe('Not established');
  });
  it('AbilityOne is unknown (null) when the record carries no business categories', () => {
    expect(classifyCompetition({ extent_competed: 'C' }).abilityone_holder).toBeNull();
  });
});

describe('competitionFactsFor — fails open, bounded', () => {
  it('a failed or slow lookup is unknown; the others still classify', async () => {
    const lookup = async (id: string) => {
      if (id === 'boom') throw new Error('500');
      if (id === 'slow') return new Promise<null>((r) => setTimeout(() => r(null), 200));
      return id === 'goodwill' ? GULFSTREAM_GOODWILL : GENCO;
    };
    const m = await competitionFactsFor(['goodwill', 'genco', 'boom', 'slow', 'goodwill'], lookup, { budgetMs: 50 });
    expect(m.size).toBe(4);
    expect(m.get('goodwill')!.class).toBe('not_competed');
    expect(m.get('boom')!.class).toBe('unknown');
    expect(m.get('slow')!.class).toBe('unknown');
    expect(competitionCounts(m.values())).toEqual({ competed: 0, not_competed: 2, unknown: 2 });
  });
});

describe('orders: the fair-opportunity field when no extent code is recorded', () => {
  it('"FAIR OPPORTUNITY GIVEN" → competed; an exception → not competed with the exception as the reason', () => {
    expect(classifyCompetition({ fair_opportunity_limited_sources_description: 'FAIR OPPORTUNITY GIVEN', number_of_offers_received: '4' })).toMatchObject({ class: 'competed', offers_received: 4 });
    expect(classifyCompetition({ fair_opportunity_limited_sources_description: 'ONLY ONE SOURCE - OTHER' })).toMatchObject({ class: 'not_competed', sole_source_reason: 'ONLY ONE SOURCE - OTHER' });
  });
  it('an extent code still wins; "NO SET ASIDE USED." is kept as set_aside_reported, not as set_aside', () => {
    const f = classifyCompetition({ extent_competed: 'A', fair_opportunity_limited_sources_description: 'URGENCY', type_set_aside_description: 'NO SET ASIDE USED.' });
    expect(f).toMatchObject({ class: 'competed', set_aside: null, set_aside_reported: 'NO SET ASIDE USED.' });
  });
});

describe('fetchAwardCompetition reads the fields USASpending actually returns (2026-11-28)', () => {
  afterEach(() => vi.unstubAllGlobals());
  // Live shape: CONT_AWD_W91YTZ25FA168_9700_GS10F0311W_4700 (order under GS10F0311W).
  const LIVE = {
    latest_transaction_contract_data: { extent_competed: null, number_of_offers_received: '3', fair_opportunity_limited: 'FAIR', fair_opportunity_limited_description: 'FAIR OPPORTUNITY GIVEN' },
    place_of_performance: { city_name: 'MARIETTA', state_code: 'GA' },
    period_of_performance: { start_date: '2025-09-01', end_date: '2027-08-31', potential_end_date: '2028-08-31 00:00:00' },
    recipient: { business_categories: [] },
  };
  it('fair_opportunity_limited_description (the real name) reaches classification; place and period are read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => LIVE })));
    const f = await fetchAwardCompetition('X');
    expect(f).toMatchObject({ fair_opportunity_limited_sources_description: 'FAIR OPPORTUNITY GIVEN', place_of_performance_city: 'MARIETTA', place_of_performance_state: 'GA', period_current_end: '2027-08-31', period_potential_end: '2028-08-31 00:00:00' });
    const c = classifyCompetition(f);
    expect(c).toMatchObject({ class: 'competed', label: 'Competed (fair opportunity)', offers_received: 3, offers_source: 'usaspending_award' });
    expect(c.award_record).toEqual({ place_of_performance_city: 'MARIETTA', place_of_performance_state: 'GA', period_current_end: '2027-08-31', period_potential_end: '2028-08-31', ceiling_base_and_all_options: null });
  });
  it('base_and_all_options (the ceiling) is read from the award record (FA857125P0025: $119,700 obligated, $299,250 ceiling)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ...LIVE, total_obligation: 119700, base_exercised_options: 119700, base_and_all_options: 299250 }) })));
    const f = await fetchAwardCompetition('CONT_AWD_FA857125P0025_9700_-NONE-_-NONE-');
    expect(f?.base_and_all_options).toBe(299250);
    expect(classifyCompetition(f).award_record?.ceiling_base_and_all_options).toBe(299250);
  });
  it('the cache key moved past v3, so a payload cached before the ceiling field is never served (Codex P2 on #3630)', () => {
    const k = competitionCacheKey('CONT_AWD_FA857125P0025_9700_-NONE-_-NONE-');
    expect(k).not.toEqual({ contract_id: 'CONT_AWD_FA857125P0025_9700_-NONE-_-NONE-', v: 3 });
    expect(Number(k.v)).toBeGreaterThanOrEqual(4);
    expect(Number(competitionCacheKey('FA857125P0025', { agency: 'Air Force' }).v)).toBeGreaterThanOrEqual(4);
  });
  it('a missing, zero or non-numeric ceiling is not reported (null), never 0', () => {
    for (const v of [null, undefined, '', 0, 'n/a', -5]) expect(awardRecordFacts({ period_current_end: '2031-01-01', base_and_all_options: v as never })?.ceiling_base_and_all_options).toBeNull();
  });
  it('a record with no place or period facts → award_record null (never empty strings)', () => {
    expect(awardRecordFacts({ extent_competed: 'A' })).toBeNull();
    expect(classifyCompetition(null).award_record).toBeNull();
  });
});

describe('order-level fair opportunity (W91YTZ25FA185: extent A + "single source" exception)', () => {
  it('class stays from the extent code; the order-level fact is exposed separately', () => {
    // Live values on CONT_AWD_W91YTZ25FA185_9700_36F79723D0073_3600 (2026-11-28).
    const c = classifyCompetition({ extent_competed: 'A', number_of_offers_received: '1', fair_opportunity_limited_sources_description: 'FAR 16.505(B)(2)(I)(G) SINGLE SOURCE' });
    expect(c.class).toBe('competed');
    expect(c).toMatchObject({ order_fair_opportunity: 'FAR 16.505(B)(2)(I)(G) SINGLE SOURCE', order_competed_among_holders: false });
  });
  it('fair opportunity given / competitive set-aside = competed among holders; absent = null (never false)', () => {
    expect(orderFairOpportunity('FAIR OPPORTUNITY GIVEN').order_competed_among_holders).toBe(true);
    expect(orderFairOpportunity('COMPETITIVE SET ASIDE').order_competed_among_holders).toBe(true);
    expect(orderFairOpportunity('URGENCY').order_competed_among_holders).toBe(false);
    expect(orderFairOpportunity(null)).toEqual({ order_fair_opportunity: null, order_competed_among_holders: null });
    expect(classifyCompetition({ extent_competed: 'A' }).order_competed_among_holders).toBeNull();
    expect(classifyCompetition(null).order_competed_among_holders).toBeNull();
  });
});

describe('Q15: a raw-PIID contract_id is resolved before the award lookup — only when unique and consistent', () => {
  const VA = { award_id: '36C25726P0687', generated_id: 'CONT_AWD_36C25726P0687_3600_-NONE-_-NONE-', agency: 'Department of Veterans Affairs', recipient: 'ACME FACILITY SERVICES LLC' };
  it('generated ids pass through without a search', async () => {
    const search = vi.fn(async () => []);
    expect(await toGeneratedAwardId('CONT_AWD_X_9700_-NONE-_-NONE-', undefined, search)).toBe('CONT_AWD_X_9700_-NONE-_-NONE-');
    expect(await toGeneratedAwardId('CONT_IDV_V1_9700', undefined, search)).toBe('CONT_IDV_V1_9700');
    expect(search).not.toHaveBeenCalled();
  });
  it('one exact match whose agency matches the row → resolved (fuzzy non-exact hits ignored)', async () => {
    const hits = [VA, { ...VA, award_id: '36C25726P06871', generated_id: 'CONT_AWD_OTHER' }];
    expect(await toGeneratedAwardId('36C25726P0687', { agency: 'Department of Veterans Affairs' }, async () => hits)).toBe(VA.generated_id);
    expect(pickUniqueAward('36c25726p0687', hits, { agency: 'department of veterans affairs' })).toBe(VA.generated_id);
  });
  it('DUPLICATE PIID: two exact matches (orders reusing "0001" under different vehicles) → unknown, never pick', () => {
    const hits = [
      { award_id: '0001', generated_id: 'CONT_AWD_0001_9700_W91ZRS24D0001_9700', agency: 'Department of Defense', recipient: 'A' },
      { award_id: '0001', generated_id: 'CONT_AWD_0001_3600_36C10B24D0002_3600', agency: 'Department of Veterans Affairs', recipient: 'B' },
    ];
    expect(pickUniqueAward('0001', hits, { agency: 'Department of Veterans Affairs' })).toBeNull();
    expect(pickUniqueAward('0001', hits)).toBeNull();
  });
  it('the same award listed twice is still one match', () => {
    expect(pickUniqueAward('36C25726P0687', [VA, { ...VA }], { agency: 'Department of Veterans Affairs' })).toBe(VA.generated_id);
  });
  it('AGENCY MISMATCH: a unique match from another agency → unknown', () => {
    expect(pickUniqueAward('36C25726P0687', [{ ...VA, agency: 'Department of Defense' }], { agency: 'Department of Veterans Affairs' })).toBeNull();
    expect(pickUniqueAward('36C25726P0687', [{ ...VA, agency: null }], { agency: 'Department of Veterans Affairs' })).toBeNull();
  });
  it('no agency on the row → the incumbent must match the recipient; neither on the row → uniqueness alone', () => {
    expect(pickUniqueAward('36C25726P0687', [VA], { recipient: 'Acme Facility Services, L.L.C.' })).toBe(VA.generated_id);
    expect(pickUniqueAward('36C25726P0687', [VA], { recipient: 'Globex Corp' })).toBeNull();
    expect(pickUniqueAward('36C25726P0687', [VA])).toBe(VA.generated_id);
  });
  it('no match, a failed search, or an empty id → unknown', async () => {
    expect(await toGeneratedAwardId('NOPE', undefined, async () => [])).toBeNull();
    expect(await toGeneratedAwardId('X1', undefined, async () => null)).toBeNull();
    expect(await toGeneratedAwardId('X2', undefined, async () => { throw new Error('boom'); })).toBeNull();
    expect(await toGeneratedAwardId('', undefined, async () => [VA])).toBeNull();
  });
});

describe('searchPiidHits: a full result page means uniqueness cannot be proven', () => {
  const page = (n: number) => ({ ok: true, json: async () => ({ results: Array.from({ length: n }, (_, i) => ({ 'Award ID': `X${i}`, generated_internal_id: `G${i}` })) }) });
  it('a full page (100) → null; short pages → hits', async () => {
    expect(await searchPiidHits('0001', 1000, (async () => page(100)) as unknown as typeof fetch)).toBeNull();
    expect((await searchPiidHits('P1', 1000, (async () => page(2)) as unknown as typeof fetch))?.length).toBe(4); // 2 per group
  });
  it('a failed search → null (unknown, not absent)', async () => {
    expect(await searchPiidHits('P1', 1000, (async () => ({ ok: false })) as unknown as typeof fetch)).toBeNull();
  });
});

describe('D1: compactCompetition keeps offers, set-aside and the option end on list items', () => {
  it('36C25024P1895 shape: 2 offers, SDVOSB, options to 2029-09-29', () => {
    const f = classifyCompetition({ extent_competed: 'A', number_of_offers_received: '2', type_set_aside_description: 'SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE', period_current_end: '2027-09-29', period_potential_end: '2029-09-29 00:00:00' });
    expect(compactCompetition(f)).toEqual({ class: 'competed', label: 'Competed · SDVOSB', offers: 2, offers_source: 'usaspending_award', set_aside: 'SDVOSB', set_aside_source: 'usaspending_award', current_end: '2027-09-29', potential_end: '2029-09-29' });
  });
  it('unknown → nulls, never zero', () => {
    expect(compactCompetition(classifyCompetition(null))).toMatchObject({ class: 'unknown', offers: null, set_aside: null, potential_end: null });
  });
});

describe('parent-vehicle fallback (shared helper)', () => {
  const vehicle = classifyCompetition({ extent_competed: 'A', number_of_offers_received: '2', type_set_aside_description: 'SERVICE DISABLED VETERAN OWNED SMALL BUSINESS SET-ASIDE' });
  it('unknown order + established vehicle → vehicle competition, labelled; the order keeps its own place/period', () => {
    const own = { ...classifyCompetition({ place_of_performance_city: 'ATHENS', period_potential_end: '2031-02-28' }) };
    const m = mergeParentVehicleFacts(own, vehicle)!;
    expect(m).toMatchObject({ class: 'competed', source: 'usaspending_parent_idv', offers_received: 2, offers_source: 'usaspending_parent_idv', set_aside_source: 'usaspending_parent_idv' });
    expect(m.award_record).toEqual(own.award_record);
  });
  it("an unknown-class order keeps its OWN reported set-aside when it borrows the vehicle's competition (Codex P2 on #3618)", () => {
    const own = classifyCompetition({ type_set_aside_description: 'WOMEN OWNED SMALL BUSINESS' });
    expect(own.class).toBe('unknown');
    const noSetAsideVehicle = classifyCompetition({ extent_competed: 'A', number_of_offers_received: '4', type_set_aside_description: 'NO SET ASIDE USED.' });
    const m = mergeParentVehicleFacts(own, noSetAsideVehicle)!;
    expect(m).toMatchObject({ class: 'competed', source: 'usaspending_parent_idv', offers_received: 4, set_aside_reported: 'WOMEN OWNED SMALL BUSINESS', set_aside_source: 'usaspending_award' });
    expect(compactCompetition(m).set_aside).toBe(compactCompetition(own).set_aside);
    expect(setAsideAllowed(compactCompetition(m).set_aside, ['WOSB'])).toBe(true);
  });
  it('established order without offers → vehicle offers (+ set-aside when the order has none)', () => {
    const own = classifyCompetition({ extent_competed: 'A' });
    expect(mergeParentVehicleFacts(own, vehicle)).toMatchObject({ source: 'usaspending_award', offers_received: 2, offers_source: 'usaspending_parent_idv', set_aside_source: 'usaspending_parent_idv' });
  });
  it('nothing to add → null; a missing or unknown parent → null', () => {
    expect(mergeParentVehicleFacts(classifyCompetition({ extent_competed: 'A', number_of_offers_received: '5' }), vehicle)).toBeNull();
    expect(mergeParentVehicleFacts(classifyCompetition({}), undefined)).toBeNull();
    expect(mergeParentVehicleFacts(classifyCompetition({}), classifyCompetition(null))).toBeNull();
  });
  it('applyParentVehicleFallback reads only orders that need it, and skips under 500 ms of budget', async () => {
    const facts = new Map([
      ['ORD_A', classifyCompetition({ extent_competed: 'A' })],
      ['ORD_B', classifyCompetition({ extent_competed: 'A', number_of_offers_received: '3' })],
      ['STAND', classifyCompetition({})],
    ]);
    const seen: string[] = [];
    await applyParentVehicleFallback(facts, new Map([['ORD_A', 'CONT_IDV_V'], ['ORD_B', 'CONT_IDV_V']]), async (id) => { seen.push(id); return { extent_competed: 'A', number_of_offers_received: '2' }; }, 5000);
    expect(seen).toEqual(['CONT_IDV_V']);
    expect(facts.get('ORD_A')!.offers_received).toBe(2);
    expect(facts.get('ORD_B')!.offers_received).toBe(3);
    const untouched = new Map([['ORD_A', classifyCompetition({ extent_competed: 'A' })]]);
    await applyParentVehicleFallback(untouched, new Map([['ORD_A', 'CONT_IDV_V']]), async () => { throw new Error('should not be called'); }, 400);
    expect(untouched.get('ORD_A')!.offers_received).toBeNull();
  });
});

