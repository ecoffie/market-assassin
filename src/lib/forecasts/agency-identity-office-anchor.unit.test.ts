/**
 * A `bureau_exact` child may also match exact `contracting_office` values.
 *
 * Gateway exports (DOI, DOT, USDA) often carry the department name in `bureau` and the real buyer only in
 * `contracting_office`. The registry recorded the gap on 2026-12-12: BOR 2,209 rows by office vs 1,103 by
 * bureau; BLM 448 vs 222; FHWA 282 vs 204. A bureau-only anchor is a subset; `offices` closes it without
 * a substring or free-text match.
 */
import { describe, it, expect } from 'vitest';
import { childAnchorExpr, FORECAST_CHILD_IDENTITIES, type ForecastChildIdentity } from './agency-identity';

const child = (anchor: ForecastChildIdentity['anchor']): ForecastChildIdentity => ({
  key: 'X', label: 'X', parent: 'DOI', parentSourceAgency: 'DOI', aliases: [], anchor,
  coverage: 'represented', confidence: 'deterministic', auditedRows: 1,
});

describe('bureau_exact with offices', () => {
  it('ORs exact bureau values with exact contracting_office values, inside the parent scope', () => {
    expect(childAnchorExpr(child({ kind: 'bureau_exact', values: ['Bureau of Land Management'], offices: ['Bureau of Land Management', 'BLM - Oregon State Office'] })))
      .toBe('and(source_agency.eq.DOI,or(bureau.in.("Bureau of Land Management"),contracting_office.in.("Bureau of Land Management","BLM - Oregon State Office")))');
  });
  it('without offices the expression is unchanged (bureau only)', () => {
    expect(childAnchorExpr(child({ kind: 'bureau_exact', values: ['Bureau of Land Management'] })))
      .toBe('and(source_agency.eq.DOI,bureau.in.("Bureau of Land Management"))');
    expect(childAnchorExpr(child({ kind: 'bureau_exact', values: ['Bureau of Land Management'], offices: [] })))
      .toBe('and(source_agency.eq.DOI,bureau.in.("Bureau of Land Management"))');
  });
  it('never emits a substring or text match', () => {
    const e = childAnchorExpr(child({ kind: 'bureau_exact', values: ['A'], offices: ['B (C)'] }));
    expect(e).not.toMatch(/ilike|imatch|like\./);
    expect(e).toContain('"B (C)"');
  });
  it('an office value with a double quote is refused, like a bureau value', () => {
    expect(() => childAnchorExpr(child({ kind: 'bureau_exact', values: ['A'], offices: ['B"'] }))).toThrow(/quote/);
  });
  it('every child that declares offices is still scoped to its parent source first', () => {
    for (const c of FORECAST_CHILD_IDENTITIES) {
      if (c.anchor.kind === 'bureau_exact' && c.anchor.offices?.length) {
        expect(childAnchorExpr(c).startsWith(`and(source_agency.eq.${c.parentSourceAgency},`)).toBe(true);
      }
    }
  });
});

import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const keys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);

describe('office-anchored DOI / DOT / USDA children (measured 2026-12-13)', () => {
  it.each([
    ['U.S. Geological Survey', 'USGS'], ['USGS', 'USGS'],
    ['Bureau of Indian Affairs and Bureau of Indian Education', 'BIA'],
    ['National Highway Traffic Safety Administration', 'NHTSA'], ['Federal Railroad Administration', 'FRA'],
    ['Federal Motor Carrier Safety Administration', 'FMCSA'], ['Federal Transit Administration', 'FTA'],
    ['Immediate Office of the Secretary of Transportation', 'DOT_OST'], ['Volpe Center', 'VOLPE'],
    ['Agricultural Research Service', 'ARS'], ['Animal and Plant Health Inspection Service', 'APHIS'],
  ])('USAspending name %s resolves to child %s with no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(keys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(forecastAgencyCoverage(term).coverage).toBe('ok');
  });
  it('matches the exact contracting_office string the source carries, scoped to the parent', () => {
    expect(forecastAgencyOrExpr(resolveForecastAgencies('USGS')))
      .toBe('and(source_agency.eq.DOI,or(bureau.in.("USGS - U. S. Geological Survey"),contracting_office.in.("USGS - U. S. Geological Survey")))');
    expect(forecastAgencyOrExpr(resolveForecastAgencies('MARAD'))).toContain('"MARAD – Office of Acquisition"'); // en dash, as the source
  });
  it('ambiguous names are not claimed: a bare "Office of the Secretary" is not DOT', () => {
    expect(keys('Office of the Secretary')).not.toContain('DOT_OST');
  });
});
