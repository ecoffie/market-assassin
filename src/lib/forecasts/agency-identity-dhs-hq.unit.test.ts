/**
 * DHS headquarters ("Office of Procurement Operations", $3.9B FY2025, coverage census 2026-12-13) and CISA resolve to
 * their own DHS rows. Measured from the live DHS APFS list the daily sync reads: "DHS HQ…" 57 rows, "DHS HQ/CISA" 23.
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';

describe('DHS HQ and CISA resolve to their own rows, never the parent', () => {
  it.each([
    ['Office of Procurement Operations', 'DHS_HQ'], ['DHS HQ', 'DHS_HQ'], ['DHS Headquarters', 'DHS_HQ'],
    ['CISA', 'CISA'], ['Cybersecurity and Infrastructure Security Agency', 'CISA'],
    ['FLETC', 'FLETC'], ['Federal Law Enforcement Training Center', 'FLETC'],
  ])('%s → child %s, no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it('both are scoped to the DHS source first, and anchor on the component path, not a loose match', () => {
    expect(expr('Office of Procurement Operations')).toMatch(/source_agency\.eq\.DHS/);
    expect(expr('CISA')).toMatch(/source_agency\.eq\.DHS/);
    expect(expr('CISA')).toMatch(/DHS HQ\/CISA/);
    expect(expr('CISA')).not.toMatch(/ilike/);
    expect(expr('Office of Procurement Operations')).not.toBe(expr('DHS'));
  });
  it('the census name reads as covered, not unresolved', () => {
    expect(forecastAgencyCoverage('Office of Procurement Operations').coverage).toBe('ok');
    expect(forecastAgencyCoverage('Cybersecurity and Infrastructure Security Agency').coverage).toBe('ok');
  });
  it('a bare "OPO" is not claimed (other agencies use the same letters)', () => {
    expect(childKeys('OPO')).toEqual([]);
  });
});
