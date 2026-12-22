import { describe, it, expect } from 'vitest';
import { forecastListTotal } from './list-total';

describe('forecastListTotal', () => {
  it('unestablished coverage is never a measured count, whatever the query returned', () => {
    expect(forecastListTotal(0, 'unestablished')).toBeNull();
    expect(forecastListTotal(12, 'unestablished')).toBeNull();
  });
  it('a covered or partial count passes through; a missing count is null', () => {
    expect(forecastListTotal(0, 'ok')).toBe(0);
    expect(forecastListTotal(41, 'partial')).toBe(41);
    expect(forecastListTotal(null, 'ok')).toBeNull();
    expect(forecastListTotal(7, null)).toBe(7);
  });
});
