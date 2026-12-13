/**
 * SEC publishes a public procurement forecast (sec.gov, "SEC FY2027 and Q1 FY2028 Procurement Forecast", PDF, dated
 * 2026-11-10; measured 2026-12-13). The registry note travels to customers through get_agency_forecasts, so it must not
 * claim SEC has no forecast: we simply do not hold it yet.
 */
import { describe, it, expect } from 'vitest';
import { FORECAST_AGENCY_IDENTITIES, resolveForecastAgencies } from './agency-identity';

describe('SEC disposition says what is true', () => {
  const sec = FORECAST_AGENCY_IDENTITIES.find((i) => i.key === 'SEC')!;
  it('still holds no rows and still never substring-matches Social Security', () => {
    expect(sec.coverage).toBe('none');
    expect(sec.codes).toEqual([]);
    expect(resolveForecastAgencies('SEC').codes).toEqual([]);
  });
  it('the note names the published forecast and does not claim there is none', () => {
    expect(sec.note).toMatch(/publishes a public procurement forecast/);
    expect(sec.note).toMatch(/does not hold yet/);
    expect(sec.note).not.toMatch(/No SEC forecast feed/);
  });
});

describe('DLA disposition says what is true', () => {
  const dla = FORECAST_AGENCY_IDENTITIES.find((i) => i.key === 'DLA')!;
  it('holds no rows, names the blocked DLA Distribution forecast, and still points to DIBBS', () => {
    expect(dla.coverage).toBe('none');
    expect(dla.note).toMatch(/Business Opportunities Forecast/);
    expect(dla.note).toMatch(/DIBBS/);
    expect(dla.note).not.toMatch(/No DLA forecast feed/);
  });
});
