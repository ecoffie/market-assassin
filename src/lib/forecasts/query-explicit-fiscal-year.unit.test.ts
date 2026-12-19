/**
 * A caller who NAMES a fiscal year gets that year, even when it has passed.
 *
 * Found 2026-12-13: Treasury's live list has 200 rows, 177 of them FY2025/FY2026. `get_agency_forecasts`
 * with `fiscal_year=FY2026` answered `none_found` because the query ANDed "fiscal_year LIKE %2026%" with
 * "fiscal_year is null OR LIKE FY2027…FY2042" — a filter that can never match a past year.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stored: Record<string, unknown>[] = [];
const calls: Array<[string, unknown[]]> = [];

function query() {
  const api: unknown = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown) => resolve({ data: stored, count: stored.length, error: null });
      }
      return (...args: unknown[]) => { calls.push([String(prop), args]); return api; };
    },
  });
  return api;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => query() }) }));

import { queryForecasts, pastFiscalYearsIncluded } from './query';

const row = (id: string, fiscal_year: string | null) => ({
  id, external_id: id, title: id, source_agency: 'Treasury', fiscal_year,
  last_synced_at: '2026-12-13T13:00:31.283Z', updated_at: '2026-08-01T00:00:00Z',
});
const futureWhitelist = () => calls.some(([m, a]) => m === 'or' && /fiscal_year\.is\.null,fiscal_year\.ilike/.test(String(a[0])));

describe('explicit fiscal year overrides the hide-past default', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T14:00:00Z')); // FY2027
    stored.length = 0; calls.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('the rule: a named year, in any spelling, includes past years; no year keeps the default', () => {
    expect(pastFiscalYearsIncluded({ fiscalYear: 'FY2026' })).toBe(true);
    expect(pastFiscalYearsIncluded({ fiscalYear: '2026' })).toBe(true);
    expect(pastFiscalYearsIncluded({ fiscalYear: 'fy26' })).toBe(true);
    expect(pastFiscalYearsIncluded({})).toBe(false);
    expect(pastFiscalYearsIncluded({ fiscalYear: '  ' })).toBe(false);
    expect(pastFiscalYearsIncluded({ includePast: true })).toBe(true);
  });

  it('fiscal_year=FY2026 returns the FY2026 rows instead of none found', async () => {
    stored.push(row('t1', 'FY2026'), row('t2', 'FY2026'));
    const r = await queryForecasts({ agency: 'Treasury', fiscalYear: 'FY2026', limit: 25 });
    expect(r.forecasts.map((f) => f.external_id)).toEqual(['t1', 't2']);
    expect(r.total).toBe(2);
    expect(futureWhitelist()).toBe(false);
  });

  it('with no year named, past years are still hidden (in SQL and in memory)', async () => {
    stored.push(row('old', 'FY2025'), row('new', 'FY2027'), row('undated', null));
    const r = await queryForecasts({ agency: 'Treasury', limit: 25 });
    expect(futureWhitelist()).toBe(true);
    expect(r.forecasts.map((f) => f.external_id).sort()).toEqual(['new', 'undated']);
  });
});
