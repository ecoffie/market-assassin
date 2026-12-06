import { describe, it, expect } from 'vitest';
import { watchBadgeLabel } from './badge-label';

describe('Watchlist badge label (#3038): unknown is never 0 or an undercount', () => {
  it('every search known: the total, nothing for 0, 99+ cap', () => {
    expect(watchBadgeLabel({ success: true, count: 7, knownCount: 7, unknownSearches: 0 })).toBe('7');
    expect(watchBadgeLabel({ success: true, count: 0, knownCount: 0, unknownSearches: 0 })).toBeNull();
    expect(watchBadgeLabel({ success: true, count: 140 })).toBe('99+');
  });
  it('some searches unknown: a labelled floor "N+", never a bare total', () => {
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 3, unknownSearches: 1 })).toBe('3+');
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 250, unknownSearches: 2 })).toBe('99+');
  });
  it('nothing known (only unknown searches) or a failed call: no badge — never "0"', () => {
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 0, unknownSearches: 1 })).toBeNull();
    expect(watchBadgeLabel({ success: false })).toBeNull();
    expect(watchBadgeLabel(null)).toBeNull();
  });
});
