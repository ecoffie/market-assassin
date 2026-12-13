/**
 * HUD forecast adapter (dark). Grids mirror the live workbook measured 2026-12-13 (HUD-Forecast-FY27-28.xlsx):
 * a title block, then the 18-column header, then one row per planned buy keyed by HUD's Plan Number.
 */
import { describe, it, expect } from 'vitest';
import {
  parseHudWorkbook, hudValue, hudSetAside, hudDescription, hudDate, fiscalQuarter, hudExternalId,
  hudForecastToDbRow, discoverHudForecastUrl, fetchHudForecastRows, type WorkbookLike,
} from './hud-forecast';

const HEADER = ['HUD Office', '', 'Fiscal Year', 'Plan Number', 'Requirement Type', 'Description', 'Primary NAICS Code ', 'MACs or GWACs', '',
  'Type of Competition', 'Total Contract Value Dollar Range (Base and All Option Values)', '', 'Point of Contact Email',
  'Solicitation Release Date (Month)', 'Award Date (Month)', 'Contract  Length', 'Contract Status', 'Modified', ''];
const ROWS: unknown[][] = [
  ['Office of Chief Administrative Officer', '', 2027, 'APP-A-2027-014', 'Recompete',
    'Radio (UHF) and Equipment - UHF Radios and Maintenance Services HUD (GSA Common Goods and Services) \r\nCurrent Contract Number: 47QACA25C0038',
    '811210', '', '', 'SOLE SOURCE 8(A)', '$200,000 to $500,000', '', 'Trina.R.Bouknight@hud.gov', 46509, 46569, 'BASE & 4 OPTIONS', '', '09/14/2026', ''],
  ['Government National Mortgage Association (Ginnie Mae)', '', 2028, 'APP-G-2028-003', 'New Contract',
    'Securitization platform modernization', '541512', 'GWAC', '', 'UNRESTRICTED', '$150 million or more', '', 'x@hud.gov', 46631, 46660, 'BASE & 4 OPTIONS', '', '', ''],
  ['Office of Housing', '', 2027, 'APP-H-2027-009', 'Recompete', 'Old requirement\r\nCurrent Contract Number: 86614320F00027',
    '541611', '', '', 'TOTAL SB', '$1 million to $2 million', '', 'y@hud.gov', 46550, 46631, 'BASE', 'Cancelled', '', ''],
];
const wb = (rows: unknown[][] = ROWS, header: unknown[] = HEADER): WorkbookLike => ({
  SheetNames: ['OFS Paginated Report'],
  sheet: () => [[null, 'Access the most recent Forecast at: www.hud.gov/stat/sdb/forecast'], header, ...rows],
});

describe('HUD forecast parsing', () => {
  it('reads the header-driven table, keyed by Plan Number; a Cancelled row is not a planned buy', () => {
    const out = parseHudWorkbook(wb());
    expect(out.rows.map((r) => r.planNumber)).toEqual(['APP-A-2027-014', 'APP-G-2028-003']);
    expect(out.cancelled).toBe(1);
    expect(out.unparsed).toEqual([]);
    expect(out.rows[0]).toMatchObject({
      title: 'Radio (UHF) and Equipment - UHF Radios and Maintenance Services HUD (GSA Common Goods and Services)',
      contractNumber: '47QACA25C0038', office: 'Office of Chief Administrative Officer', fiscalYear: 'FY2027',
      naicsCode: '811210', setAside: '8(a) Sole Source', valueMin: 200000, valueMax: 500000,
      solicitationDate: '2027-05-02', awardDate: '2027-07-01', awardQuarter: 'Q4', pocEmail: 'trina.r.bouknight@hud.gov',
    });
  });
  it('value bands keep only their stated bounds; "or more" has no maximum', () => {
    expect(hudValue('$5 million to $10 million')).toEqual({ min: 5e6, max: 1e7 });
    expect(hudValue('$150 million or more')).toEqual({ min: 1.5e8 });
    expect(hudValue('$10,000 to $25,000')).toEqual({ min: 10000, max: 25000 });
    expect(hudValue('TBD')).toEqual({});
  });
  it('competition labels map to the planned set-aside; N/A stays unknown', () => {
    expect(hudSetAside('COMPETITIVE 8(A)')).toBe('8(a)');
    expect(hudSetAside('TOTAL SB')).toBe('Small Business');
    expect(hudSetAside('Total Small Business')).toBe('Small Business');
    expect(hudSetAside('UNRESTRICTED')).toBe('Full & Open');
    expect(hudSetAside('WOMAN-OWNED SB')).toBe('WOSB');
    expect(hudSetAside('N/A')).toBeUndefined();
  });
  it('splits the title from the current contract number; dates and quarters are fiscal', () => {
    expect(hudDescription('A title\r\nCurrent Contract Number: 86614322F00028')).toEqual({ title: 'A title', contractNumber: '86614322F00028' });
    expect(hudDescription('No contract line')).toEqual({ title: 'No contract line', contractNumber: undefined });
    expect(hudDate('June')).toBeUndefined();
    expect([fiscalQuarter('2027-10-01'), fiscalQuarter('2028-01-15'), fiscalQuarter('2027-05-02'), fiscalQuarter('2027-09-30')]).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
  });
  it('fails loud on header drift and on a data line without a plan number', () => {
    expect(() => parseHudWorkbook(wb(ROWS, HEADER.map((h) => (h === 'Type of Competition' ? 'Competition' : h))))).toThrow(/header drift — missing competition/);
    expect(() => parseHudWorkbook({ SheetNames: ['x'], sheet: () => [['nothing here']] })).toThrow(/layout changed/);
    expect(parseHudWorkbook(wb([['Office of Housing', '', 2027, '', 'Recompete', 'Untitled plan', '541611', '', '', 'TOTAL SB', '$1 million to $2 million']])).unparsed).toHaveLength(1);
  });
});

describe('HUD forecast rows', () => {
  it('maps to agency_forecasts with the plan number as identity and the HUD office as bureau', () => {
    const [r] = parseHudWorkbook(wb()).rows;
    const row = hudForecastToDbRow(r, { syncedAt: '2025-06-01T13:00:00Z', sourceUrl: 'https://www.hud.gov/x.xlsx' });
    expect(row).toMatchObject({
      source_agency: 'HUD', source_type: 'osdbu_xlsx', external_id: 'HUD-APP-A-2027-014',
      department: 'Department of Housing and Urban Development', bureau: 'Office of Chief Administrative Officer',
      fiscal_year: 'FY2027', anticipated_quarter: 'Q4', anticipated_award_date: '2027-07-01', solicitation_date: '2027-05-02',
      estimated_value_min: 200000, estimated_value_max: 500000, set_aside_type: '8(a) Sole Source',
      incumbent_contract_number: '47QACA25C0038', status: 'forecasted',
    });
    expect(String(row.description)).toContain('HUD competition type: SOLE SOURCE 8(A).');
    expect(hudExternalId({ planNumber: 'app-g-2028-003' })).toBe('HUD-APP-G-2028-003');
  });
  it('finds the main workbook link and never the OIG file', () => {
    const html = '<a href="/sites/default/files/SDB/documents/HUD-OIG-Forecast.xlsx">OIG</a><a href="/sites/default/files/SDB/documents/HUD-Forecast-FY27-28.xlsx">x</a>';
    expect(discoverHudForecastUrl(html)).toBe('https://www.hud.gov/sites/default/files/SDB/documents/HUD-Forecast-FY27-28.xlsx');
    expect(discoverHudForecastUrl('<a href="/x/HUD-OIG-Forecast.xlsx">OIG</a>')).toBeNull();
  });
  it('fetch fails loud when the page links no workbook, and refuses a non-xlsx body', async () => {
    const page = (html: string) => ({ ok: true, status: 200, text: async () => html, arrayBuffer: async () => new ArrayBuffer(0) });
    await expect(fetchHudForecastRows(() => wb(), async () => page('<html></html>'))).rejects.toThrow(/links no HUD-Forecast/);
    const html = '<a href="/d/HUD-Forecast-FY27-28.xlsx">x</a>';
    const fetchImpl = async (url: string) => (url.endsWith('.xlsx')
      ? { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new TextEncoder().encode('<html>').buffer as ArrayBuffer }
      : page(html));
    await expect(fetchHudForecastRows(() => wb(), fetchImpl)).rejects.toThrow(/not an xlsx/);
  });
  it('fetch returns unique rows and the cancelled count', async () => {
    const html = '<a href="/d/HUD-Forecast-FY27-28.xlsx">x</a>';
    const fetchImpl = async (url: string) => ({
      ok: true, status: 200, text: async () => html,
      arrayBuffer: async () => (url.endsWith('.xlsx') ? new TextEncoder().encode('PK fake').buffer as ArrayBuffer : new ArrayBuffer(0)),
    });
    const out = await fetchHudForecastRows(() => wb(), fetchImpl, () => new Date('2025-06-01T00:00:00Z'));
    expect(out.rows.map((r) => r.external_id)).toEqual(['HUD-APP-A-2027-014', 'HUD-APP-G-2028-003']);
    expect(out.cancelled).toBe(1);
    expect(out.sourceUrl).toBe('https://www.hud.gov/d/HUD-Forecast-FY27-28.xlsx');
  });
});

describe('HUD fetch retries a flapping site', () => {
  it('retries 503 and thrown timeouts, then succeeds; a 404 is returned at once', async () => {
    const { withRetry } = await import('./hud-forecast');
    const seq = [503, 0, 200];
    let calls = 0;
    const flaky = withRetry(async () => {
      const s = seq[calls++];
      if (s === 0) throw new Error('timeout');
      return { ok: s === 200, status: s, text: async () => 'ok', arrayBuffer: async () => new ArrayBuffer(0) };
    }, 4, 0);
    expect((await flaky('u', { headers: {} })).status).toBe(200);
    expect(calls).toBe(3);
    let n = 0;
    const notFound = withRetry(async () => { n++; return { ok: false, status: 404, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }; }, 4, 0);
    expect((await notFound('u', { headers: {} })).status).toBe(404);
    expect(n).toBe(1);
  });
  it('gives up after the last attempt and still fails loud', async () => {
    const { withRetry } = await import('./hud-forecast');
    let n = 0;
    const down = withRetry(async () => { n++; return { ok: false, status: 503, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }; }, 3, 0);
    expect((await down('u', { headers: {} })).status).toBe(503);
    expect(n).toBe(3);
  });
});
