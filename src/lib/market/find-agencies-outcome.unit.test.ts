import { describe, it, expect } from 'vitest';
import {
  countCategoryActivityRows,
  emptyMarketResponse,
  isConfirmedEmpty,
  isMarketConfirmedEmpty,
  UNCONFIRMED_EMPTY_MESSAGE,
} from './find-agencies-outcome';

const EMPTY_OK = { success: true, agencies: [], upstream_failed: false };

describe('emptyMarketResponse — 0 only when every source confirms an empty market', () => {
  it('all three answered and empty → confirmed empty (a real 0)', () => {
    const r = emptyMarketResponse({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: { count: 0 }, department: { count: 0 } });
    expect(r.empty_confirmed).toBe(true);
    expect(r.total_count).toBe(0);
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: 'not_fetched', department: 'not_fetched' })).toBe(true);
  });
  it('set-aside sample empty but the unrestricted search found buyers → NOT confirmed', () => {
    const r = emptyMarketResponse({ primary: EMPTY_OK, unrestricted: { success: true, agencies: [{}], upstream_failed: false }, roster: { count: 0 }, department: { count: 0 } });
    expect(r.empty_confirmed).toBe(false);
    expect(r.total_count).toBeNull();
    expect(r.error).toBe('upstream_error');
  });
  it('an unknown roster, or any upstream failure, is not confirmation', () => {
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: 'failed', department: { count: 0 } })).toBe(false);
    expect(isMarketConfirmedEmpty({ primary: { ...EMPTY_OK, upstream_failed: true }, unrestricted: EMPTY_OK, roster: { count: 0 }, department: { count: 0 } })).toBe(false);
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: { success: false }, roster: { count: 0 }, department: { count: 0 } })).toBe(false);
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: { count: 3 }, department: { count: 0 } })).toBe(false);
  });
  it('department-level spend, or an unknown department aggregate, is not an empty market', () => {
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: { count: 0 }, department: { count: 2 } })).toBe(false);
    expect(isMarketConfirmedEmpty({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: { count: 0 }, department: 'failed' })).toBe(false);
  });
});

describe('isConfirmedEmpty — needs an explicit all-answered flag', () => {
  it('only success + empty array + upstream_failed === false confirms', () => {
    expect(isConfirmedEmpty({ success: true, agencies: [], upstream_failed: false })).toBe(true);
    expect(isConfirmedEmpty({ success: true, upstream_failed: false })).toBe(false); // missing agencies array is not confirmation
    expect(isConfirmedEmpty({ success: true, agencies: [] })).toBe(false); // missing flag is not confirmation
    expect(isConfirmedEmpty({ success: true, agencies: [], upstream_failed: true })).toBe(false);
    expect(isConfirmedEmpty({ success: false, agencies: [] })).toBe(false);
    expect(isConfirmedEmpty({ success: true, agencies: [{}], upstream_failed: false })).toBe(false);
  });
  it('the outage message cannot read as an empty market', () => {
    expect(UNCONFIRMED_EMPTY_MESSAGE).not.toMatch(/no matching agencies|no agencies/i);
  });
});

describe('countCategoryActivityRows — unusable/unparsed rows never confirm empty', () => {
  it('counts unnamed, blank, null, or non-string-name rows even when amount is 0', () => {
    expect(countCategoryActivityRows([{ name: '', amount: 0 }])).toBe(1);
    expect(countCategoryActivityRows([{ name: '   ', amount: 0 }])).toBe(1);
    expect(countCategoryActivityRows([{ name: null, amount: 0 }])).toBe(1);
    expect(countCategoryActivityRows([{ amount: 0 }])).toBe(1);
    expect(countCategoryActivityRows([{ name: 123, amount: 0 }])).toBe(1);
    expect(countCategoryActivityRows([Object.assign([], { name: 'Forest Service', amount: 0 })])).toBe(1);
  });

  it('only usable named rows with explicit finite amount === 0 leave count at 0', () => {
    expect(countCategoryActivityRows([])).toBe(0);
    expect(countCategoryActivityRows([{ name: 'Forest Service', amount: 0 }])).toBe(0);
  });
});
