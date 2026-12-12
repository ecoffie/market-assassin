/**
 * Coverage loop dispositions (docs/agents/coverage-team.md, class 4 "no public source"). The repeatable dollar census
 * (scripts/coverage-census.mts) listed these as `unresolved_publisher` — an unknown name — although we KNOW there is
 * no forecast to hold. An honest "publisher without forecasts" (pointing at the parent that does publish) is the
 * truthful answer; an unknown name invites a loose text match.
 *
 *   Air Force  $98.4B FY25 — no public forecast (email-only; FORECAST-SOURCE-LEDGER.md, verified 2026-08-01)
 *   US Mint     $2.5B FY25 — not in Treasury's published forecast (live source, 7 bureaus, 2026-12-12)
 *   HHS ASPR    $1.4B FY25 — no ASPR rows under the HHS publisher (measurement 2026-12-12T18:53:34.447Z)
 */
import { describe, it, expect } from 'vitest';
import { resolveForecastAgencies, forecastAgencyOrExpr, resolveForecastAgencyIdentity } from './agency-identity';
import { forecastAgencyCoverage } from '@/mcp/tools/forecasts';

describe('dispositions read as publisher_without_forecasts, never unresolved', () => {
  it.each([
    // USAspending official names first — the names the census and customers copy.
    ['Department of the Air Force', 'AIR_FORCE', 'DOD'],
    ['Air Force', 'AIR_FORCE', 'DOD'],
    ['USAF', 'AIR_FORCE', 'DOD'],
    ['United States Mint', 'US_MINT', 'Treasury'],
    ['US Mint', 'US_MINT', 'Treasury'],
    ['Office of Assistant Secretary for Preparedness and Response', 'ASPR', 'HHS'],
    ['ASPR', 'ASPR', 'HHS'],
    // DoD probe 2026-12-12 (USAspending official names first).
    ['Missile Defense Agency', 'MDA', 'DOD'],
    ['Defense Information Systems Agency', 'DISA', 'DOD'],
    ['Defense Threat Reduction Agency', 'DTRA', 'DOD'],
  ])('%s → %s (parent with data: %s)', (name, key, parent) => {
    const id = resolveForecastAgencyIdentity(name);
    expect(id?.key).toBe(key);
    expect(id?.coverage).toBe('none');
    const cov = forecastAgencyCoverage(name);
    expect(cov.coverage).toBe('unestablished');
    expect(cov.gaps).toHaveLength(1);
    expect(cov.gaps[0]).toMatchObject({ reason: 'publisher_without_forecasts', parentWithData: parent });
    expect(resolveForecastAgencies(name).unresolved).toEqual([]);
  });

  it('matches NOTHING — never a loose text match over other publishers\' rows', () => {
    for (const name of ['Air Force', 'United States Mint', 'ASPR']) {
      expect(forecastAgencyOrExpr(resolveForecastAgencies(name))).toBe('source_agency.is.null');
    }
  });

  it('exact names only: a different organisation that contains the words stays unresolved', () => {
    expect(resolveForecastAgencyIdentity('Air Force Research Laboratory')).toBeNull();
    expect(resolveForecastAgencies('Air Force Research Laboratory').unresolved).toEqual(['Air Force Research Laboratory']);
  });

  it('USTRANSCOM is deliberately NOT a disposition — it publishes a structured forecast workbook on SAM.gov', () => {
    expect(resolveForecastAgencyIdentity('USTRANSCOM')).toBeNull();
    expect(resolveForecastAgencyIdentity('U.S. Transportation Command')).toBeNull();
  });

  it('DCSA is deliberately NOT a disposition — its forecast PDF is attached to a SAM.gov special notice', () => {
    expect(resolveForecastAgencyIdentity('DCSA')).toBeNull();
    expect(resolveForecastAgencyIdentity('Defense Counterintelligence and Security Agency')).toBeNull();
  });

  it('DHA is deliberately NOT a disposition — it publishes a public forecast and has an adapter', () => {
    expect(resolveForecastAgencyIdentity('Defense Health Agency')).toBeNull();
  });

  it('parents keep their coverage: DOD, Army, Treasury and HHS still resolve to data', () => {
    for (const p of ['DOD', 'Army', 'Treasury', 'HHS']) expect(forecastAgencyCoverage(p).coverage, p).toBe('ok');
  });

  it('every disposition carries its evidence in the note', () => {
    for (const k of ['AIR_FORCE', 'US_MINT', 'ASPR', 'MDA', 'DISA', 'DTRA']) {
      const id = resolveForecastAgencyIdentity(k)!;
      expect(id.note ?? '', k).toMatch(/2026-/);
    }
  });
});
