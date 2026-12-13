/**
 * Treasury's Fiscal Service, FinCEN and TTB, and HHS's Office of the Assistant Secretary for Administration, resolve to
 * their own rows. Measured 2026-12-13 from the live lists the daily syncs read: Treasury bureau "BUREAU OF THE FISCAL
 * SERVICE" 31, "FINANCIAL CRIME ENFORCEMENT NETWORK" 53, "ALCOHOL AND TOBACCO TAX AND TRADE BUREAU" 18; HHS division ASA 14.
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';
import { treasuryForecastToDbRow } from './treasury-forecast';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';

describe('Treasury bureaus and HHS ASA resolve to their own rows, never the parent', () => {
  it.each([
    ['Bureau of the Fiscal Service', 'FISCAL_SERVICE'], ['Fiscal Service', 'FISCAL_SERVICE'],
    ['FinCEN', 'FINCEN'], ['Financial Crimes Enforcement Network', 'FINCEN'],
    ['TTB', 'TTB'], ['Alcohol and Tobacco Tax and Trade Bureau', 'TTB'],
    ['Office of the Assistant Secretary for Administration', 'HHS_ASA'], ['HHS ASA', 'HHS_ASA'],
  ])('%s → child %s, no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it('anchors are the exact source bureau values, scoped to the parent source', () => {
    expect(expr('FinCEN')).toMatch(/source_agency\.eq\.Treasury/);
    expect(expr('FinCEN')).toMatch(/FINANCIAL CRIME ENFORCEMENT NETWORK/);
    expect(expr('Fiscal Service')).toMatch(/BUREAU OF THE FISCAL SERVICE/);
    expect(expr('Office of the Assistant Secretary for Administration')).toMatch(/source_agency\.eq\.HHS/);
    expect(expr('TTB')).not.toMatch(/ilike/);
  });
  it('the anchor equals what the Treasury mapper writes as bureau', () => {
    const row = treasuryForecastToDbRow({ id: 'x', title: 't', bureau: 'FINANCIAL CRIME ENFORCEMENT NETWORK' } as never, { syncedAt: '2026-12-13T13:00:00Z' });
    expect(row.bureau).toBe('FINANCIAL CRIME ENFORCEMENT NETWORK');
  });
  it('a bare "ASA" is not claimed, and DOL OASAM keeps its own identity', () => {
    expect(childKeys('ASA')).toEqual([]);
    expect(childKeys('Office of the Assistant Secretary for Administration and Management')).toEqual(['OASAM']);
  });
  it('the census names read as covered', () => {
    expect(forecastAgencyCoverage('Bureau of the Fiscal Service').coverage).toBe('ok');
    expect(forecastAgencyCoverage('Office of the Assistant Secretary for Administration').coverage).toBe('ok');
  });
});
