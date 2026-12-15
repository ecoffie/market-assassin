/**
 * HRSA and ACF resolve to their own HHS rows. Measured from the live HHS list the daily sync reads
 * (osdbu.hhs.gov, 3,847 rows, 2026-12-13): divisionAcronym "HRSA" 46 rows, "ACF" 9. hhs-ingest writes
 * bureau = 'HHS ' + division, so the anchor is the exact source value.
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';
import { toDbRow as hhsRowToDbRow } from './hhs-ingest';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';

describe('HRSA and ACF resolve to their own rows, never the HHS parent', () => {
  it.each([
    ['HRSA', 'HRSA'], ['Health Resources and Services Administration', 'HRSA'],
    ['ACF', 'ACF'], ['Administration for Children and Families', 'ACF'],
  ])('%s → child %s, no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it('both are scoped to the HHS source and anchor on the exact bureau, not a loose match', () => {
    expect(expr('HRSA')).toMatch(/source_agency\.eq\.HHS/);
    expect(expr('HRSA')).toMatch(/HHS HRSA/);
    expect(expr('ACF')).toMatch(/HHS ACF/);
    expect(expr('HRSA')).not.toMatch(/ilike/);
    expect(expr('ACF')).not.toBe(expr('HHS'));
  });
  it('the anchor equals what the HHS ingest writes for that division', () => {
    expect(hhsRowToDbRow({ uuid: 'u1', title: 't', division: 'HRSA' } as never).bureau).toBe('HHS HRSA');
    expect(hhsRowToDbRow({ uuid: 'u2', title: 't', division: 'ACF' } as never).bureau).toBe('HHS ACF');
  });
  it('the census names read as covered, not unresolved', () => {
    expect(forecastAgencyCoverage('Health Resources and Services Administration').coverage).toBe('ok');
    expect(forecastAgencyCoverage('Administration for Children and Families').coverage).toBe('ok');
  });
});
