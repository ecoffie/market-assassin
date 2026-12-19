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

  it('DHS_HQ and CISA are disjoint (Codex P2): every measured DHS HQ component falls under exactly one child', async () => {
    const { FORECAST_CHILD_IDENTITIES, bureauMatchesChild, childAnchorExpr } = await import('./agency-identity');
    const dhs = FORECAST_CHILD_IDENTITIES.filter((c) => c.parentSourceAgency === 'DHS');
    const measured: Array<[string, number]> = [['DHS HQ/CISA', 23], ['DHS HQ/MGMT', 22], ['DHS HQ/S&T', 5], ['DHS HQ', 5], ['DHS HQ/OPA', 1], ['DHS HQ/OPO', 1], ['DHS HQ/CISA/CSD', 1]];
    for (const [bureau] of measured) expect(dhs.filter((c) => bureauMatchesChild(c, bureau)).map((c) => c.key)).toHaveLength(1);
    const hq = dhs.find((c) => c.key === 'DHS_HQ')!;
    expect(bureauMatchesChild(hq, 'DHS HQ/CISA')).toBe(false);
    expect(bureauMatchesChild(hq, 'DHS HQ/CISA/CSD')).toBe(false);
    expect(bureauMatchesChild(hq, 'DHS HQ/CISAX')).toBe(true); // only the exact sub-path is carved out
    expect(childAnchorExpr(hq)).toContain('bureau.not.like.DHS HQ/CISA/*');
    // The floor counts only DHS_HQ's own rows: 57 under the prefix minus CISA's 23.
    expect(hq.auditedRows).toBe(measured.slice(0, 6).filter(([b]) => bureauMatchesChild(hq, b)).reduce((s, [, n]) => s + n, 0));
  });
});
