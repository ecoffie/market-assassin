/**
 * ICE, USCIS, FDA, CDC and IRS child identities (data gap census, 2026-12-12). Their forecast rows were already held
 * under DHS / HHS / Treasury, but the names did not resolve, so customers saw a coverage gap. Anchors and auditedRows
 * are copied from the read-only measurement of 2026-12-12T16:05:40Z.
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr, FORECAST_CHILD_IDENTITIES } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';
const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);

describe('ICE / USCIS / FDA / CDC / IRS resolve to their own rows, never the parent', () => {
  it.each([
    ['ICE', 'ICE'], ['Immigration and Customs Enforcement', 'ICE'], ['U.S. Immigration and Customs Enforcement', 'ICE'],
    ['USCIS', 'USCIS'], ['U.S. Citizenship and Immigration Services', 'USCIS'],
    ['FDA', 'FDA'], ['Food and Drug Administration', 'FDA'],
    ['CDC', 'CDC'], ['Centers for Disease Control and Prevention', 'CDC'],
    ['IRS', 'IRS'], ['Internal Revenue Service', 'IRS'],
  ])('%s → child %s, no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });

  it('every new child is scoped to its parent source_agency first', () => {
    expect(expr('ICE')).toMatch(/source_agency\.eq\.DHS/);
    expect(expr('USCIS')).toMatch(/source_agency\.eq\.DHS/);
    expect(expr('FDA')).toMatch(/source_agency\.eq\.HHS/);
    expect(expr('CDC')).toMatch(/source_agency\.eq\.HHS/);
    expect(expr('IRS')).toMatch(/source_agency\.eq\.Treasury/);
  });

  it('ICE matches exactly "ICE" or the "ICE/" path, never a loose ICE% prefix', () => {
    const e = expr('ICE');
    expect(e).not.toMatch(/ICE%/);
    expect(e).not.toMatch(/ilike/);
    expect(expr('ICE')).not.toBe(expr('DHS'));
  });

  it('anchors and audited counts are the measured values', () => {
    const c = (k: string) => FORECAST_CHILD_IDENTITIES.find((x) => x.key === k)!;
    expect(c('ICE').anchor).toEqual({ kind: 'bureau_component', components: ['ICE'] });
    expect(c('USCIS').anchor).toEqual({ kind: 'bureau_component', components: ['USCIS'] });
    expect(c('FDA').anchor).toEqual({ kind: 'bureau_exact', values: ['HHS FDA'] });
    expect(c('CDC').anchor).toEqual({ kind: 'bureau_exact', values: ['HHS CDC'] });
    expect(c('IRS').anchor).toEqual({ kind: 'bureau_exact', values: ['INTERNAL REVENUE SERVICE'] });
    expect([c('ICE'), c('USCIS'), c('FDA'), c('CDC'), c('IRS')].map((x) => x.auditedRows)).toEqual([166, 116, 1033, 560, 71]);
  });

  it('the coverage gap closes on every surface that uses the shared rule', () => {
    for (const t of ['ICE', 'USCIS', 'FDA', 'CDC', 'IRS', 'Internal Revenue Service']) {
      expect(forecastAgencyCoverage(t), t).toEqual({ coverage: 'ok', gaps: [] });
    }
  });

  it('parents are unchanged: DHS / HHS / Treasury still resolve to their full source_agency', () => {
    expect(resolveForecastAgencies('DHS').codes).toEqual(['DHS']);
    expect(resolveForecastAgencies('HHS').codes).toEqual(['HHS']);
    expect(resolveForecastAgencies('Treasury').codes).toEqual(['Treasury']);
  });
});
