/**
 * DHA Long Range Acquisition Forecast adapter (coverage loop, DoD probe 2026-12-12). DHA: $18.4B FY2025 obligations,
 * 0 forecast rows held. Fixture = the app's own PDF extractor output for the live FY2027 LRAF (public, no contacts).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDhaForecastText, dhaValue, dhaDate, dhaForecastToDbRow, fetchDhaForecastRows, DHA_FORECAST_URL } from './dha-forecast';
import { resolveForecastAgencies } from './agency-identity';

const TEXT = readFileSync(join(__dirname, '__fixtures__', 'dha', 'lraf-fy2027.txt'), 'utf8');
const NOW = () => new Date('2025-06-01T12:00:00Z');

describe('parseDhaForecastText', () => {
  const p = parseDhaForecastText(TEXT);
  it('parses all 26 planned procurements with nothing left unparsed', () => {
    expect(p.unparsed).toEqual([]);
    expect(p.rows).toHaveLength(26);
    expect(p.updatedAsOf).toBe('29 October 2026');
  });
  it('joins a wrapped description', () => {
    expect(p.rows[0]).toMatchObject({ title: 'Assessment of Readiness and Mission Operational Resources (ARMOR)', naicsCode: '541715', pscCode: 'DA10' });
    expect(p.rows[0].valueMin).toBeUndefined();
    expect(p.rows[0].valueMax).toBeUndefined(); // TBD is unknown, never 0
  });
  it('maps a NAICS title printed in the NAICS column to its code (and keeps the title)', () => {
    const cpd = p.rows.find((r) => r.title === 'Competitive Plans Demonstration (CPD)')!;
    expect(cpd).toMatchObject({ naicsCode: '524114', naicsDescription: 'Direct Health and Medical Insurance Carriers', pscCode: 'Q201', valueMin: 100e6, valueMax: 250e6, startDate: '2027-12-31', fiscalYear: 'FY2028' });
  });
  it('TBD NAICS / PSC stay empty, never a guess', () => {
    const r = p.rows.find((x) => x.title === 'Information Technology Assurance Support Services')!;
    expect(r.naicsCode).toBeUndefined();
    expect(r.pscCode).toBeUndefined();
    expect(r).toMatchObject({ valueMin: 1e6, valueMax: 10e6 });
  });
  it('a changed layout surfaces as unparsed, not silence', () => {
    const broken = TEXT.replace('JTS JTETS 541715 R499 <$60M 1/30/2027', 'JTS JTETS | 541715 | R499 | 1/30/2027');
    expect(parseDhaForecastText(broken).unparsed.length).toBeGreaterThan(0);
  });
});

describe('dhaValue / dhaDate', () => {
  it.each([
    ['<$60M', { max: 60e6 }], ['>$10M', { min: 10e6 }], ['$10B', { min: 10e9, max: 10e9 }],
    ['$60-$70M', { min: 60e6, max: 70e6 }], ['$750M - $1B', { min: 750e6, max: 1e9 }], ['<$1M', { max: 1e6 }], ['TBD', {}],
  ])('%s', (raw, want) => expect(dhaValue(raw)).toEqual(want));
  it('federal fiscal year starts Oct 1; two-digit years expand', () => {
    expect(dhaDate('12/18/2026')).toEqual({ iso: '2026-12-18', fy: 'FY2027', quarter: 'Q1' }); // date-ok: a start date printed in the source document, not a clock (expires 2027-12-31)
    expect(dhaDate('8/31/2028')).toEqual({ iso: '2028-08-31', fy: 'FY2028', quarter: 'Q4' });
    expect(dhaDate('12/31/27')).toEqual({ iso: '2027-12-31', fy: 'FY2028', quarter: 'Q1' });
  });
});

describe('fetchDhaForecastRows — fails loud, never an empty success', () => {
  const pdf = (status = 200, type = 'application/pdf') => async () => ({ ok: status === 200, status, headers: { get: () => type }, arrayBuffer: async () => new ArrayBuffer(8) });
  const extractOk = async () => ({ text: TEXT });
  it('maps 26 unique rows to DHA, with the source URL and no contact fields', async () => {
    const { rows } = await fetchDhaForecastRows(extractOk, pdf() as never, NOW);
    expect(rows).toHaveLength(26);
    expect(new Set(rows.map((r) => r.external_id)).size).toBe(26);
    for (const r of rows) {
      expect(r).toMatchObject({ source_agency: 'DHA', source_url: DHA_FORECAST_URL, status: 'forecasted', last_synced_at: '2025-06-01T12:00:00.000Z' });
      expect(Object.keys(r).filter((k) => /poc|contact|email/i.test(k))).toEqual([]);
    }
  });
  it.each([
    ['HTTP error', pdf(503), extractOk, /HTTP 503/],
    ['not a PDF (link moved)', pdf(200, 'text/html'), extractOk, /not a PDF/],
    ['empty document', pdf(), async () => ({ text: 'Long Range Acquisition Forecast\nStay Connected' }), /0 rows/],
    ['layout change', pdf(), async () => ({ text: TEXT.replace('JTS JTETS 541715 R499 <$60M', 'JTS JTETS | 541715 | R499') }), /did not parse/],
  ])('%s', async (_n, f, ex, msg) => {
    await expect(fetchDhaForecastRows(ex as never, f as never, NOW)).rejects.toThrow(msg);
  });
});

describe('stays dark until the rows are loaded', () => {
  it('no agency identity resolves DHA yet — an empty corpus must not read as covered', () => {
    expect(resolveForecastAgencies('Defense Health Agency').codes).toEqual([]);
    expect(resolveForecastAgencies('DHA').codes).toEqual([]);
  });
  it('the row carries the bureau a future child identity will anchor on', () => {
    const r = dhaForecastToDbRow(parseDhaForecastText(TEXT).rows[1], { syncedAt: 'x' });
    expect(r).toMatchObject({ department: 'Department of Defense', bureau: 'Defense Health Agency', naics_code: '541715', psc_code: 'R499', estimated_value_max: 60e6 });
  });
});
