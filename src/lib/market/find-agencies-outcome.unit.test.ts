import { describe, it, expect } from 'vitest';
import { isConfirmedEmpty, unconfirmedEmptyResponse, UNCONFIRMED_EMPTY_MESSAGE } from './find-agencies-outcome';

describe('unconfirmedEmptyResponse — 0 only for confirmed emptiness', () => {
  it('an empty result with an errored upstream is a failure, not "No matching agencies"', () => {
    const r = unconfirmedEmptyResponse({ success: true, agencies: [], upstream_failed: true });
    expect(r).not.toBeNull();
    expect(r!.success).toBe(false);
    expect(r!.error).toBe('upstream_error');
    expect(r!.error).not.toMatch(/no matching agencies|no agencies/i); // the panel's settled-zero signal
    expect(r!.total_count).toBeNull();
  });
  it('a confirmed empty (every request answered) is left to the "no matching agencies" path', () => {
    expect(unconfirmedEmptyResponse({ success: true, agencies: [], upstream_failed: false })).toBeNull();
    expect(unconfirmedEmptyResponse({ success: true, agencies: [] })).toBeNull();
  });
  it('rows, or an explicit find-agencies failure, are not touched', () => {
    expect(unconfirmedEmptyResponse({ success: true, agencies: [{}], upstream_failed: true })).toBeNull();
    expect(unconfirmedEmptyResponse({ success: false, upstream_failed: true })).toBeNull();
  });
});

describe('isConfirmedEmpty — needs an explicit all-answered flag', () => {
  it('only success + empty + upstream_failed === false confirms', () => {
    expect(isConfirmedEmpty({ success: true, agencies: [], upstream_failed: false })).toBe(true);
    expect(isConfirmedEmpty({ success: true, agencies: [] })).toBe(false); // missing flag is not confirmation
    expect(isConfirmedEmpty({ success: true, agencies: [], upstream_failed: true })).toBe(false);
    expect(isConfirmedEmpty({ success: false, agencies: [] })).toBe(false);
    expect(isConfirmedEmpty({ success: true, agencies: [{}], upstream_failed: false })).toBe(false);
  });
  it('the outage message cannot read as an empty market', () => {
    expect(UNCONFIRMED_EMPTY_MESSAGE).not.toMatch(/no matching agencies|no agencies/i);
  });
});
