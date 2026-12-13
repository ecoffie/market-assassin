/**
 * Coverage loop disposition (docs/agents/coverage-team.md, class "no public source"): Treasury Departmental Offices.
 *
 * MEASURED 2026-12-13T00:42:59Z (live, read-only POSTs to the guest Apex endpoint the Treasury sync uses,
 * https://osdbu.forecast.treasury.gov/webruntime/api/apex/execute):
 *   • getListForFilter_Bureau lists "DEPARTMENTAL OFFICES" (with IG, OCC, OTS, SIGPR, SIGTARP and the Mint) as a
 *     selectable bureau.
 *   • getData with bureauFilter ["DEPARTMENTAL OFFICES"] returns [] (control: ["INTERNAL REVENUE SERVICE"] returns 142
 *     listing entries), and the unfiltered getData returns 7 bureaus with no "Departmental" text in any field.
 * MEASURED 2026-12-12T18:53:34.447Z (read-only, agency_forecasts): source_agency='Treasury' holds the same 7 bureaus,
 *   no Departmental Offices rows.
 * So DO is a publisher with no forecasts, not an unknown name and not an ingest gap.
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr, resolveForecastAgencyIdentity } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

describe('Treasury Departmental Offices reads as publisher_without_forecasts, never unresolved', () => {
  it.each([
    'Departmental Offices', // USAspending official subtier name under the Department of the Treasury
    'DEPARTMENTAL OFFICES', // the Treasury forecast site's own bureau-filter value
    'Treasury Departmental Offices',
  ])('%s → TREASURY_DO (parent with data: Treasury)', (name) => {
    const id = resolveForecastAgencyIdentity(name);
    expect(id?.key).toBe('TREASURY_DO');
    expect(id?.coverage).toBe('none');
    const cov = forecastAgencyCoverage(name);
    expect(cov.coverage).toBe('unestablished');
    expect(cov.gaps).toHaveLength(1);
    expect(cov.gaps[0]).toMatchObject({ reason: 'publisher_without_forecasts', parentWithData: 'Treasury' });
    expect(resolveForecastAgencies(name).unresolved).toEqual([]);
  });

  it('matches NOTHING — never a loose text match over Treasury bureau rows', () => {
    expect(forecastAgencyOrExpr(resolveForecastAgencies('Departmental Offices'))).toBe('source_agency.is.null');
  });

  it('exact names only: a bare "DO" or another department\'s office stays unresolved', () => {
    for (const name of ['DO', 'Departmental Administration']) {
      expect(resolveForecastAgencyIdentity(name)?.key ?? null, name).not.toBe('TREASURY_DO');
    }
  });

  it('Treasury itself keeps its coverage', () => {
    expect(forecastAgencyCoverage('Treasury').coverage).toBe('ok');
  });

  it('the disposition carries its evidence in the note', () => {
    const id = resolveForecastAgencyIdentity('TREASURY_DO')!;
    expect(id.note ?? '').toMatch(/2026-12-1/);
    expect(id.note ?? '').toMatch(/DEPARTMENTAL OFFICES/);
  });
});
