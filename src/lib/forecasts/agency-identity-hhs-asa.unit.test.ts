/**
 * HHS's Office of the Assistant Secretary for Administration resolves to its own rows. Measured 2026-12-13 from the live
 * HHS list the daily sync reads: divisionAcronym "ASA" 14 rows (bureau "HHS ASA"). USAspending names this buyer "Office of
 * the Assistant Secretary for Administration" ($0.6B FY2025, coverage census).
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';

describe('HHS ASA resolves to its own rows, never the parent', () => {
  it.each([['Office of the Assistant Secretary for Administration'], ['HHS ASA']])('%s → HHS_ASA, no parent codes', (term) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual(['HHS_ASA']);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it('anchors on the exact HHS bureau, scoped to the HHS source', () => {
    expect(expr('HHS ASA')).toMatch(/source_agency\.eq\.HHS/);
    expect(expr('HHS ASA')).toMatch(/HHS ASA/);
    expect(expr('HHS ASA')).not.toMatch(/ilike/);
  });
  it('a bare "ASA" is not claimed, and DOL OASAM keeps its own identity', () => {
    expect(childKeys('ASA')).toEqual([]);
    expect(childKeys('Office of the Assistant Secretary for Administration and Management')).toEqual(['OASAM']);
  });
  it('the census name reads as covered', () => {
    expect(forecastAgencyCoverage('Office of the Assistant Secretary for Administration').coverage).toBe('ok');
  });
});
