/**
 * The Forecast (Coming soon) set-aside filter selects exactly the rows the map pins label with the ticked group.
 * Fixture: every distinct non-null agency_forecasts.set_aside_type in production with its row count
 * (read-only SELECT, 2026-12-04, job 7421462342 on #2688: 61 values, 17,284 non-null rows).
 */
import { describe, it, expect } from 'vitest';
import VALUES from './__fixtures__/forecast-set-aside-values-2026-12-04.json';
import { mapSetAside, SET_GROUPS } from './map-data';
import { forecastSetAsideGroupOf, forecastSetAsideMatches, forecastSetAsideOrExpr, forecastSetAsideGroups } from './forecast-set-aside-filter';

const rows = VALUES as Array<[string, number]>;
const FILTER_GROUPS = ['SDVOSB', 'VOSB', 'VSB', 'SB', '8A', 'WOSB', 'HZ'] as const;

describe('the SQL twin agrees with the pin labeller on every measured value', () => {
  it.each(rows)('%s', (value) => {
    const pin = mapSetAside(value).key;
    const g = forecastSetAsideGroupOf(value);
    for (const G of FILTER_GROUPS) expect(g === G, `${value}: twin=${g} pin=${pin} group=${G}`).toBe(pin === G);
  });

  it('and on every SAM code the map knows', () => {
    for (const grp of SET_GROUPS) for (const code of grp.codes.filter(Boolean)) {
      const pin = mapSetAside(code).key;
      const g = forecastSetAsideGroupOf(code);
      for (const G of FILTER_GROUPS) expect(g === G, `${code}: twin=${g} pin=${pin}`).toBe(pin === G);
    }
  });
});

describe('what each map key selects (row counts from the fixture)', () => {
  const count = (key: string) => rows.filter(([v]) => forecastSetAsideMatches(v, key)).reduce((s, [, n]) => s + n, 0);
  it('SDVOSB_ONLY: the six service-disabled spellings (338 rows); VOSB: the two veteran spellings (97)', () => {
    expect(count('SDVOSB_ONLY')).toBe(215 + 64 + 48 + 5 + 4 + 2);
    expect(count('VOSB')).toBe(96 + 1);
  });
  it('legacy SDVOSB (frozen) = SDVOSB + VOSB + VSB; a multi-select is the union', () => {
    expect(count('SDVOSB')).toBe(count('SDVOSB_ONLY') + count('VOSB') + count('VSB'));
    expect(count('SDVOSB_ONLY,VOSB')).toBe(count('SDVOSB_ONLY') + count('VOSB'));
  });
  it('"Other Than Small Business" and "Full and Open with SB Reserves" are never Small Business', () => {
    expect(forecastSetAsideMatches('Other Than Small Business', 'SB')).toBe(false);
    expect(forecastSetAsideMatches('Full and Open with SB Reserves', 'SB')).toBe(false);
    expect(forecastSetAsideMatches('Small Business Set Aside - Total', 'SB')).toBe(true);
  });
  it('"8(a) with HUB Zone Preference" follows the labeller (HUBZone), and "8(a)" is matched despite the parentheses', () => {
    expect(forecastSetAsideMatches('8(a) with HUB Zone Preference', 'HZ')).toBe(true);
    expect(forecastSetAsideMatches('8(a) with HUB Zone Preference', '8A')).toBe(false);
    expect(forecastSetAsideMatches('8(a)', '8A')).toBe(true);
  });
  it('a NULL or TBD value never matches a set-aside filter', () => {
    for (const k of ['SDVOSB', 'SB', 'VOSB']) { expect(forecastSetAsideMatches(null, k)).toBe(false); expect(forecastSetAsideMatches('TBD', k)).toBe(false); }
  });
});

describe('the PostgREST expression', () => {
  it('no supported key → no filter (null), exactly as before', () => {
    expect(forecastSetAsideOrExpr(null)).toBeNull();
    expect(forecastSetAsideOrExpr('')).toBeNull();
    expect(forecastSetAsideOrExpr('NONE')).toBeNull();
    expect(forecastSetAsideGroups('OTHER,NONE')).toBeNull();
  });
  it('holds no parentheses inside a value (PostgREST .or() grammar) and filters set_aside_type only', () => {
    const expr = forecastSetAsideOrExpr('SDVOSB,8A')!;
    const values = [...expr.matchAll(/\.ilike\.([^,()]*)/g)].map((m) => m[1]);
    expect(values.length).toBeGreaterThan(5);
    expect(values.some((v) => v.includes('8_a_'))).toBe(true);
    expect(expr.replace(/set_aside_type\.ilike\.[^,()]*/g, '').replace(/and|or|not\.|[(),]/g, '')).toBe('');
  });
});
