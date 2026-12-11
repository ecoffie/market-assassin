/**
 * bestAnnouncedMatch, completion dates and the state/DC match over rows produced by the PARSER from real-shaped
 * announcement text (never hand-set primaries). Pure: no database.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { bestAnnouncedMatch, mentionsState, searchAnnouncedAwards, toAnnouncedAward, type DodAwardDbRow, type DodAwardsSource } from './lookup';
import { parseParagraph } from './parse';

// Fixed clock: nothing here reads today's date, but the announcement date below is fixed against this one.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-10T15:00:00Z')); });
afterAll(() => vi.useRealTimers());

let seq = 0;
function rowFromText(text: string, over: Partial<DodAwardDbRow> = {}): DodAwardDbRow {
  const p = parseParagraph(text, 'NAVY', seq);
  return {
    id: `r${seq++}`, announcement_id: 'a', announcement_date: '2026-10-15', component: p.component, ordinal: p.ordinal,
    raw_text: p.raw_text, parse_status: p.parse_status, contractors: p.contractors, multiple_award: p.multiple_award,
    amount_usd: p.amount_usd, action: p.action, contract_numbers: p.contract_numbers, primary_contract_number: p.primary_contract_number,
    modification_number: p.modification_number, work_locations: p.work_locations, completion_date: p.completion_date,
    contracting_activity: p.contracting_activity, competed: p.competed, offers_received: p.offers_received,
    obligated_at_award_usd: p.obligated_at_award_usd, ...over,
  };
}
const award = (text: string) => toAnnouncedAward(rowFromText(text));

// Real announcement text (2026-09-03), closed with the parent number as the parser's "closing parenthesis" form.
const LOCKHEED_ORDER = 'Lockheed Martin Corp., Syracuse, New York, is awarded a $14,600,000 firm-fixed-price delivery order (N00024-26-F-6263) under a previously awarded indefinite-delivery/indefinite quantity contract (N00024-25-D-6211) for AN/BLQ-10 spares for submarine electronic warfare systems on new construction and in-service submarines. Work will be performed in Syracuse, New York, and is expected to be completed by February 2028. Fiscal 2025 other procurement (Navy) funds in the amount of $14,292,045 (98%); and fiscal 2024 other procurement (Navy) funds in the amount of $307,955 (2%), will be obligated at the time of award, of which, $307,955 will expire at the end of the current fiscal year. The Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-25-D-6211).';
// The same award as announced on 2026-09-03: no closing parenthesis, so the order number comes first in the text.
const LOCKHEED_ORDER_NO_CLOSE = LOCKHEED_ORDER.replace(' (N00024-25-D-6211).', '.');
// Real announcement text (2025-02-03): the base IDIQ.
const LOCKHEED_IDIQ = 'Lockheed Martin Rotary and Mission Systems, Syracuse, New York, is awarded a $551,012,019 cost-plus-incentive-fee, fixed-price incentive (firm-target), and firm-fixed-price, indefinite-delivery/indefinite-quantity contract for engineering and technical support and production of the submarine AN/BLQ-10 electronic warfare systems on new-construction and in-service submarines. This contract includes options which, if exercised, would bring the cumulative value of this contract to $1,365,790,743. Work will be performed in Syracuse, New York, and is expected to be completed by January 2030. Fiscal 2025 shipbuilding and conversion (Navy) funds in the amount of $2,000,000 will be obligated to satisfy the minimum guarantee and begin engineering efforts under delivery order N00024-25-F-6260 and the funds will not expire at the end of the current fiscal year. The requirement was competitively procured through full and open competition via System for Award Management (SAM.gov) with one offer received in response to this solicitation. Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-25-D-6211).';
// Shape: the order lists its PARENT first and states no closing parenthesis.
const ORDER_PARENT_FIRST = 'Acme Systems Inc., Norfolk, Virginia, is awarded a $9,800,000 firm-fixed-price task order under a previously awarded indefinite-delivery/indefinite-quantity contract (N00024-25-D-6211) for engineering spares, designated order N00024-26-F-6270. Work will be performed in Norfolk, Virginia, and is expected to be completed by March 2028. Fiscal 2026 other procurement (Navy) funds in the amount of $9,800,000 will be obligated at the time of award. The Naval Sea Systems Command, Washington, D.C., is the contracting activity.';
// Real announcement text (2014-10-03): the order is a bare 4-digit number against the parent.
const NORTHROP_ORDER_0035 = 'Northrop Grumman Technical Services, Herndon, Virginia, has been awarded a $62,504,835 delivery order (0035) to previously awarded contract FA8106-10-D-0001 for contractor logistic services for aircraft and spares to support the KC-10 program. Work will be performed at McGuire Air Force Base, New Jersey, and is expected to be completed by Sept. 30, 2015. Fiscal 2015 operations and maintenance funds in the amount of $62,504,835 are being obligated at the time of award. Air Force Life Cycle Management Center, Tinker Air Force Base, Oklahoma, is the contracting activity.';
const MULTI_IDIQ = 'Alpha Corp., Norfolk, Virginia (N00024-26-D-4312); Beta LLC,* San Diego, California (N00024-26-D-4313); and Gamma Inc., Huntsville, Alabama (N00024-26-D-4314), have each been awarded a $250,000,000 firm-fixed-price, indefinite-delivery/indefinite-quantity multiple-award contract for ship repair. Work will be performed in Norfolk, Virginia, and is expected to be completed by June 2031. The Naval Sea Systems Command, Washington, D.C., is the contracting activity.';
const ORDER_ON_4312 = 'Alpha Corp., Norfolk, Virginia, is awarded a $12,000,000 firm-fixed-price task order (N00024-26-F-7001) under a previously awarded multiple-award contract (N00024-26-D-4312) for repairs aboard Navy vessels. Work will be performed in Norfolk, Virginia, and is expected to be completed by May 2027. The Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-26-D-4312).';

describe('the parser shapes these rows (documented, so the tests below cannot pass by hand-set primaries)', () => {
  it('the closing parenthesis makes the PARENT the order\'s primary number', () => {
    const p = parseParagraph(LOCKHEED_ORDER, 'NAVY', 0);
    expect(p.action).toBe('order');
    expect(p.primary_contract_number).toBe('N00024-25-D-6211');
    expect(p.contract_numbers).toEqual(['N00024-26-F-6263', 'N00024-25-D-6211']);
  });
  it('without a closing parenthesis the first number in the text is the fallback', () => {
    const p = parseParagraph(ORDER_PARENT_FIRST, 'NAVY', 0);
    expect(p.action).toBe('order');
    expect(p.primary_contract_number).toBeNull();
    expect(p.contract_numbers).toEqual(['N00024-25-D-6211', 'N00024-26-F-6270']);
  });
});

describe('bestAnnouncedMatch: an order or modification is never the announced award for its parent', () => {
  it('the Lockheed order (parent is its closing number) is not the announced award for the parent IDIQ; it is for its own number', () => {
    const order = award(LOCKHEED_ORDER);
    expect(bestAnnouncedMatch([order], 'N00024-25-D-6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N0002425D6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N00024-26-F-6263')).toBe(order);
    expect(order.contract_number).toBe('N00024-26-F-6263');
  });
  it('an order that lists its parent first with no closing parenthesis is not the parent\'s announced award', () => {
    const order = award(ORDER_PARENT_FIRST);
    expect(order.contract_number).toBe('N00024-26-F-6270');
    expect(bestAnnouncedMatch([order], 'N00024-25-D-6211')).toBeNull();
    expect(bestAnnouncedMatch([order], 'N00024-26-F-6270')).toBe(order);
  });
  it('a bare 4-digit order number gives the order no number of its own: never the parent\'s announced award', () => {
    const order = award(NORTHROP_ORDER_0035);
    expect(order.action).toBe('order');
    expect(bestAnnouncedMatch([order], 'FA8106-10-D-0001')).toBeNull();
    expect(bestAnnouncedMatch([order], 'FA810610D0001')).toBeNull();
  });
  it('[orderOnParent, baseIdiq]: the newer order does not shadow the base IDIQ', () => {
    const order = award(LOCKHEED_ORDER);
    const base = award(LOCKHEED_IDIQ);
    expect(base.action).toBe('award');
    expect(bestAnnouncedMatch([order, base], 'N00024-25-D-6211')).toBe(base);
    expect(bestAnnouncedMatch([base, order], 'N00024-25-D-6211')).toBe(base);
    expect(bestAnnouncedMatch([award(LOCKHEED_ORDER_NO_CLOSE), base], 'N00024-25-D-6211')).toBe(base);
  });
  it('[orderOn4312, multiIdiq]: the newer order does not shadow the multiple-award IDIQ', () => {
    const order = award(ORDER_ON_4312);
    const multi = award(MULTI_IDIQ);
    expect(order.action).toBe('order');
    expect(multi.multiple_award).toBe(true);
    expect(bestAnnouncedMatch([order, multi], 'N00024-26-D-4312')).toBe(multi);
    expect(bestAnnouncedMatch([order, multi], 'N0002426D4313')).toBe(multi);
    expect(bestAnnouncedMatch([order], 'N00024-26-D-4312')).toBeNull();
  });
  it('a modification is never the announced award', () => {
    const mod = award('Lockheed Martin Corp., Syracuse, New York, is awarded a $9,500,000 cost-plus-incentive-fee contract modification to a previously awarded delivery order (N00024-25-F-6260) under an indefinite-delivery/indefinite-quantity contract (N00024-25-D-6211) to exercise options for engineering support. Work will be performed in Syracuse, New York, and is expected to be completed by February 2027. The Naval Sea Systems Command, Washington, D.C., is the contracting activity.');
    expect(mod.action).toBe('modification');
    expect(bestAnnouncedMatch([mod], 'N00024-25-D-6211')).toBeNull();
    expect(bestAnnouncedMatch([mod], 'N00024-25-F-6260')).toBeNull();
  });
  it('a base award row is still the announced award for its own number', () => {
    const base = award(LOCKHEED_IDIQ);
    expect(bestAnnouncedMatch([base], 'N00024-25-D-6211')).toBe(base);
  });
});

describe('completion dates are derived from the stored paragraph when none is stored', () => {
  // Rows as stored by dod-announcement-v1.1 (already in the table): month-only and trailing dates were not stored.
  const idiq = (tail: string, number: string) => `Acme Systems Inc., Norfolk, Virginia, has been awarded a $50,000,000 firm-fixed-price, indefinite-delivery/indefinite-quantity contract for engineering support. ${tail} The Naval Facilities Engineering Systems Command, Washington, D.C., is the contracting activity (${number}).`;

  it('month-only phrasings give "Month YYYY" (the stored column is null)', () => {
    const a = rowFromText(idiq('Work will be performed in Norfolk, Virginia, and is expected to be completed by December 2034.', 'N40080-27-D-1008'), { completion_date: null });
    expect(a.completion_date).toBeNull();
    expect(toAnnouncedAward(a).completion_date).toBe('December 2034');
    const b = rowFromText(idiq('The estimated completion date is December 2031.', 'N00421-27-D-1001'), { completion_date: null });
    expect(b.completion_date).toBeNull();
    expect(toAnnouncedAward(b).completion_date).toBe('December 2031');
  });
  it('a trailing full date gives ISO', () => {
    const r = rowFromText(idiq('Work will be performed in Norfolk, Virginia, with a Dec. 22, 2028, performance completion date.', 'N40080-27-D-1009'), { completion_date: null });
    expect(r.completion_date).toBeNull();
    expect(toAnnouncedAward(r).completion_date).toBe('2028-12-22');
    const month = rowFromText(idiq('Work will be performed in Norfolk, Virginia, with an Oct. 2018 performance completion date.', 'N40080-18-D-1010'), { completion_date: null });
    expect(toAnnouncedAward(month).completion_date).toBe('October 2018');
  });
  it('a stored date still wins its format; nothing stated is null', () => {
    const r = rowFromText(idiq('Work is expected to be completed by September 2027.', 'N40080-27-D-1011'), { completion_date: '2027-09-30' });
    expect(toAnnouncedAward(r).completion_date).toBe('September 2027');
    expect(toAnnouncedAward(rowFromText(idiq('Work will be performed in Norfolk, Virginia.', 'N40080-27-D-1012'))).completion_date).toBeNull();
  });
  it('a calendar-invalid date is null, never a guess', () => {
    for (const phrase of ['and is expected to be completed by Feb. 29, 2018.', 'with a April 31, 2017, performance completion date.', 'The performance completion date is Feb. 29, 2100.']) {
      expect(toAnnouncedAward(rowFromText(idiq(`Work will be performed in Norfolk, Virginia, ${phrase}`, 'N40080-18-D-1013'))).completion_date, phrase).toBeNull();
    }
    expect(toAnnouncedAward(rowFromText(idiq('The performance completion date is Feb. 29, 2020.', 'N40080-20-D-1014'), { completion_date: null })).completion_date).toBe('2020-02-29');
  });
});

describe('DC is not Washington state', () => {
  it('maps "Washington Navy Yard" and "Washington, D. C." to the District of Columbia', () => {
    for (const t of ['Washington Navy Yard', 'Washington Navy Yard, D.C.', 'Washington, D. C.', 'Washington, D.C.', 'Washington DC', 'D. C.']) {
      expect(mentionsState(t, 'District of Columbia'), t).toBe(true);
      expect(mentionsState(t, 'Washington'), t).toBe(false);
    }
    expect(mentionsState('Seattle, Washington', 'Washington')).toBe(true);
    expect(mentionsState('Seattle, Washington', 'District of Columbia')).toBe(false);
    expect(mentionsState('Bremerton, Washington, and Washington Navy Yard', 'Washington')).toBe(true);
  });
});

describe('searchAnnouncedAwards: complete is false whenever matching rows are not all shown', () => {
  const mk = (n: number): DodAwardDbRow => rowFromText(`Firm ${n}, Norfolk, Virginia, is awarded a $10,000,000 firm-fixed-price contract for parts. Work will be performed in Norfolk, Virginia. The Naval Sea Systems Command, Washington, D.C., is the contracting activity (N00024-26-C-${String(n).padStart(4, '0')}).`);
  const src = (rows: DodAwardDbRow[]): DodAwardsSource => ({ byContractNumbers: async () => [], search: async () => rows });
  it('matching rows cut by limit', async () => {
    const r = await searchAnnouncedAwards(src([mk(1), mk(2), mk(3)]), { state_name: 'Virginia', limit: 2 });
    expect(r.state === 'found' && r.awards.length).toBe(2);
    expect(r.state === 'found' && r.complete).toBe(false);
  });
  it('everything matching is shown: no complete flag', async () => {
    const r = await searchAnnouncedAwards(src([mk(1), mk(2)]), { state_name: 'Virginia', limit: 2 });
    expect(r).toMatchObject({ state: 'found' });
    expect(r.state === 'found' && r.complete).toBeUndefined();
  });
});
