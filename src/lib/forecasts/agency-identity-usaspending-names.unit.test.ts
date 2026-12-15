/**
 * Coverage loop cycle (docs/PLAN-data-coverage-loop.md): USAspending's OFFICIAL sub-agency names must resolve to the
 * identity we hold. The repeatable dollar census (scripts/coverage-census.mts) found "Federal Prison System / Bureau of
 * Prisons" ($2.05B FY25) reading as unresolved although BOP has been a held child since #3299 — the name customers and
 * the census copy from USAspending is not the one we had aliased.
 *
 * Names below are copied from USAspending's FY2025 awarding_subagency list (fetched 2026-12-12). Anchors for the five
 * new children come from the read-only measurement of 2026-12-12T18:53:34.447Z; the three Treasury ones were also
 * confirmed against the live Treasury source the same day (same bureau Name, same counts).
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, FORECAST_CHILD_IDENTITIES } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

const childKeys = (t: string) => resolveForecastAgencies(t).children.map((c) => c.key);
const child = (k: string) => FORECAST_CHILD_IDENTITIES.find((c) => c.key === k)!;

describe('USAspending official sub-agency names resolve to the held child', () => {
  it.each([
    ['Federal Prison System / Bureau of Prisons', 'BOP'],
    ['Bureau of Alcohol, Tobacco, Firearms and Explosives Acquisition and Property Management Division', 'ATF'],
    ['Federal Prison Industries / Unicor', 'FPI'],
    ['Office of Justice Programs', 'OJP'],
    ['Bureau of the Fiscal Service', 'FISCAL_SERVICE'],
    // Held children whose official names already resolved — pinned so a refactor cannot regress them.
    ['Federal Bureau of Investigation', 'FBI'],
    ['Drug Enforcement Administration', 'DEA'],
    ['U.S. Marshals Service', 'USMS'],
    ['Federal Aviation Administration', 'FAA'],
    ['Federal Highway Administration', 'FHWA'],
    ['Maritime Administration', 'MARAD'],
    ['Indian Health Service', 'IHS'],
    ['Agricultural Marketing Service', 'AMS'],
    ['Bureau of Reclamation', 'BOR'],
    ['Bureau of Land Management', 'BLM'],
    ['Internal Revenue Service', 'IRS'],
    ['Food and Drug Administration', 'FDA'],
    ['Centers for Disease Control and Prevention', 'CDC'],
  ])('%s → %s', (name, key) => {
    expect(childKeys(name)).toEqual([key]);
    expect(resolveForecastAgencies(name).unresolved).toEqual([]);
    expect(forecastAgencyCoverage(name)).toEqual({ coverage: 'ok', gaps: [] });
  });
});

describe('new children carry the measured anchors', () => {
  it('DOJ FPI / OJP and Treasury Fiscal Service / FinCEN / TTB', () => {
    expect(child('FPI')).toMatchObject({ parentSourceAgency: 'DOJ', anchor: { kind: 'bureau_exact', values: ['FPI-1542'] }, auditedRows: 57 });
    expect(child('OJP')).toMatchObject({ parentSourceAgency: 'DOJ', anchor: { kind: 'bureau_exact', values: ['OJP-1550'] }, auditedRows: 52 });
    expect(child('FISCAL_SERVICE')).toMatchObject({ parentSourceAgency: 'Treasury', anchor: { kind: 'bureau_exact', values: ['BUREAU OF THE FISCAL SERVICE'] }, auditedRows: 31 });
    expect(child('FINCEN')).toMatchObject({ parentSourceAgency: 'Treasury', anchor: { kind: 'bureau_exact', values: ['FINANCIAL CRIME ENFORCEMENT NETWORK'] }, auditedRows: 53 });
    expect(child('TTB')).toMatchObject({ parentSourceAgency: 'Treasury', anchor: { kind: 'bureau_exact', values: ['ALCOHOL AND TOBACCO TAX AND TRADE BUREAU'] }, auditedRows: 18 });
  });

  it('FinCEN resolves by its common spelling too (the source writes "CRIME", the agency is "Crimes")', () => {
    expect(childKeys('FinCEN')).toEqual(['FINCEN']);
    expect(childKeys('Financial Crimes Enforcement Network')).toEqual(['FINCEN']);
  });

  it('a parent name still means the whole parent — never a child', () => {
    expect(resolveForecastAgencies('Department of Justice').codes).toEqual(['DOJ']);
    expect(resolveForecastAgencies('Department of the Treasury').codes).toEqual(['Treasury']);
  });
});
