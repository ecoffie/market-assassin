/**
 * Batch 2 child identities (data gap census, docs/DATA-GAP-CENSUS-2026-12-12.md). Fifteen agencies whose
 * forecast rows were already HELD under DOJ / DOT / DOL / DOI / USDA / HHS / Treasury bureau values but whose
 * names did not resolve — four of them (FAA, FBI, DEA, ATF) were even shipped as coverage:'none', telling
 * customers we hold nothing. Anchors and auditedRows are copied from the read-only measurement of
 * 2026-12-12T18:53:34.447Z (Eric's local session).
 */
import { describe, it, expect } from 'vitest';
import {
  resolveForecastAgencies, forecastAgencyOrExpr, resolveForecastAgencyIdentity,
  FORECAST_CHILD_IDENTITIES,
} from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const expr = (t: string) => forecastAgencyOrExpr(resolveForecastAgencies(t)) ?? '';
const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const child = (k: string) => FORECAST_CHILD_IDENTITIES.find((x) => x.key === k)!;

describe('batch-2 children resolve to their own rows, never the parent, never unresolved', () => {
  it.each([
    ['IHS', 'IHS'], ['Indian Health Service', 'IHS'],
    ['AMS', 'AMS'], ['Agricultural Marketing Service', 'AMS'],
    ['BOR', 'BOR'], ['Bureau of Reclamation', 'BOR'],
    ['BLM', 'BLM'], ['Bureau of Land Management', 'BLM'],
    ['FAA', 'FAA'], ['Federal Aviation Administration', 'FAA'],
    ['FHWA', 'FHWA'], ['Federal Highway Administration', 'FHWA'],
    ['MARAD', 'MARAD'], ['Maritime Administration', 'MARAD'],
    ['BOP', 'BOP'], ['Federal Bureau of Prisons', 'BOP'],
    ['FBI', 'FBI'], ['Federal Bureau of Investigation', 'FBI'],
    ['DEA', 'DEA'], ['Drug Enforcement Administration', 'DEA'],
    ['USMS', 'USMS'], ['U.S. Marshals Service', 'USMS'],
    ['ATF', 'ATF'], ['BATFE', 'ATF'],
    ['OBDS', 'OBDS'],
    ['OASAM', 'OASAM'],
    ['BEP', 'BEP'], ['Bureau of Engraving and Printing', 'BEP'],
  ])('%s → child %s, no parent codes', (term, key) => {
    const r = resolveForecastAgencies(term);
    expect(childKeys(term)).toEqual([key]);
    expect(r.codes).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });

  it('every batch-2 child is scoped to its parent source_agency first', () => {
    const parents: Record<string, string> = {
      IHS: 'HHS', AMS: 'USDA', BOR: 'DOI', BLM: 'DOI', FAA: 'DOT', FHWA: 'DOT', MARAD: 'DOT',
      BOP: 'DOJ', FBI: 'DOJ', DEA: 'DOJ', USMS: 'DOJ', ATF: 'DOJ', OBDS: 'DOJ', OASAM: 'DOL', BEP: 'Treasury',
    };
    for (const [key, parent] of Object.entries(parents)) {
      expect(expr(key), key).toMatch(new RegExp(`source_agency\\.eq\\.${parent}`));
      expect(expr(key), key).not.toBe(expr(parent));
      expect(expr(key), key).not.toMatch(/ilike/);
    }
  });

  it('anchors and audited counts are the measured values', () => {
    expect(child('IHS').anchor).toEqual({ kind: 'bureau_exact', values: ['HHS IHS'] });
    expect(child('AMS').anchor).toEqual({ kind: 'bureau_exact', values: ['Agricultural Marketing Service'], offices: ['Agricultural Marketing Service'] });
    expect(child('BOR').anchor).toEqual({ kind: 'bureau_exact', values: ['U.S. Bureau of Reclamation', 'Bureau of Reclamation'], offices: ['U.S. Bureau of Reclamation', 'Bureau of Reclamation'] });
    expect(child('BLM').anchor).toEqual({ kind: 'bureau_exact', values: ['Bureau of Land Management'], offices: ['Bureau of Land Management'] });
    expect(child('FAA').anchor).toEqual({ kind: 'bureau_exact', values: [
      'FAA - Mike Monroney Aeronautical Center', 'FAA - Central Service Area', 'FAA - Western Service Area',
      'FAA - FAA National Headquarters', 'FAA - William J. Hughes Technical Center', 'FAA - Eastern Service Area',
    ], offices: [
      'FAA - Mike Monroney Aeronautical Center', 'FAA - Central Service Area', 'FAA - Western Service Area',
      'FAA - FAA National Headquarters', 'FAA - William J. Hughes Technical Center', 'FAA - Eastern Service Area',
    ] });
    expect(child('FHWA').anchor).toEqual({ kind: 'bureau_exact', values: ['Federal Highway Administration (FHWA)'], offices: ['Federal Highway Administration (FHWA)'] });
    expect(child('MARAD').anchor).toEqual({ kind: 'bureau_exact', values: [
      'Maritime Administration (MARAD)', 'MARAD – New York - Kings Point', 'MARAD – Office of Acquisition', 'MARAD – South Atlantic Region',
    ], offices: [
      'Maritime Administration (MARAD)', 'MARAD – New York - Kings Point', 'MARAD – Office of Acquisition', 'MARAD – South Atlantic Region',
    ] });
    expect(child('BOP').anchor).toEqual({ kind: 'bureau_exact', values: ['BOP-1540'] });
    expect(child('FBI').anchor).toEqual({ kind: 'bureau_exact', values: ['FBI-1549'] });
    expect(child('DEA').anchor).toEqual({ kind: 'bureau_exact', values: ['DEA-1524'] });
    expect(child('USMS').anchor).toEqual({ kind: 'bureau_exact', values: ['USMS-1544'] });
    expect(child('ATF').anchor).toEqual({ kind: 'bureau_exact', values: ['ATF-1560'] });
    expect(child('OBDS').anchor).toEqual({ kind: 'bureau_exact', values: ['OBDs-1501'] });
    expect(child('OASAM').anchor).toEqual({ kind: 'bureau_exact', values: [
      'OASAM-Office of Chief Information Officer', 'OASAM-Office of the Assistant Secretary for Administration and Management',
    ] });
    expect(child('BEP').anchor).toEqual({ kind: 'bureau_exact', values: ['BUREAU OF ENGRAVING AND PRINTING'] });
    expect([
      'IHS', 'AMS', 'BOR', 'BLM', 'FAA', 'FHWA', 'MARAD', 'BOP', 'FBI', 'DEA', 'USMS', 'ATF', 'OBDS', 'OASAM', 'BEP',
    ].map((k) => child(k).auditedRows)).toEqual([4059, 1403, 1103, 222, 287, 204, 36, 417, 164, 63, 53, 43, 29, 48, 23]);
  });

  it('the four converted agencies are no longer coverage:none top-level identities', () => {
    // FAA, FBI, DEA and ATF told customers "we hold nothing" until 2026-12-12. The measurement
    // found their rows, so the none-identities are GONE and only the child identities remain.
    for (const k of ['FAA', 'FBI', 'DEA', 'ATF']) {
      expect(resolveForecastAgencyIdentity(k), k).toBeNull();
      expect(expr(k), k).not.toBe('source_agency.is.null');
    }
    // The agencies we still genuinely hold nothing for are untouched.
    expect(resolveForecastAgencyIdentity('DLA')!.coverage).toBe('none');
    expect(resolveForecastAgencyIdentity('SOCOM')!.coverage).toBe('none');
    expect(resolveForecastAgencyIdentity('SEC')!.coverage).toBe('none');
  });

  it('the coverage gap closes on every surface that uses the shared rule', () => {
    for (const t of ['IHS', 'AMS', 'Bureau of Reclamation', 'BLM', 'FAA', 'FHWA', 'MARAD', 'BOP', 'FBI', 'DEA', 'USMS', 'ATF', 'OASAM', 'BEP']) {
      expect(forecastAgencyCoverage(t), t).toEqual({ coverage: 'ok', gaps: [] });
    }
  });

  it('formerly partial children match bureau OR the exact contracting office, and say so', () => {
    // Dept-generic bureau rows (DOI/DOT/USDA) carry the real buyer only in contracting_office. These children
    // were bureau-only SUBSETS (coverage:'partial'); since 2026-12-13 their anchors also match the same exact
    // values in contracting_office, so they are no longer labelled partial. The note keeps the history.
    for (const k of ['AMS', 'BOR', 'BLM', 'FAA', 'FHWA', 'MARAD']) {
      const c = child(k);
      expect(c.coverage, k).toBe('represented');
      expect(c.anchor.kind === 'bureau_exact' && c.anchor.offices?.length, k).toBeTruthy();
      expect(c.note ?? '', k).toMatch(/Was PARTIAL/);
      expect(expr(k), k).toContain('contracting_office.in.(');
    }
    for (const k of ['IHS', 'BOP', 'FBI', 'DEA', 'USMS', 'ATF', 'OBDS', 'OASAM', 'BEP']) {
      expect(child(k).coverage, k).toBe('represented');
    }
  });

  it('parents are unchanged: DOJ / DOL / DOT still resolve to their full source_agency', () => {
    for (const p of ['DOJ', 'DOL', 'DOT', 'DOI', 'USDA', 'HHS', 'Treasury']) {
      expect(resolveForecastAgencies(p).codes).toEqual([p]);
      expect(expr(p)).toBe(`source_agency.in.(${p})`);
    }
  });
});
