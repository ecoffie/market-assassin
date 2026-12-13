/**
 * USPTO procurement forecast adapter (coverage loop, census 2026-12-13: USPTO $0.9B FY2025, no source held). The fixture
 * copies the live FY27-FY28 workbook's header and real rows; contracting-officer names and emails are placeholders.
 */
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  parseUsptoWorkbook, usptoValue, usptoRelease, usptoNaics, usptoSetAside, usptoPlace, usptoOfficer, usptoDate,
  usptoForecastToDbRow, discoverUsptoForecastUrl, fetchUsptoForecastRows, usptoXlsxReader, USPTO_VENDOR_PAGE, type WorkbookLike,
} from './uspto-forecast';
import { resolveForecastAgencyIdentity } from './agency-identity';

const HDR = ['Fiscal Year', 'Procurement Plan Description', 'Type of Requirement', 'IT / Non-IT Acquisition Package', 'Procurement Type', 'Estimated Solicitation Release', 'Estimated Contract Award Value:', 'Projected Period of Performance Start Date', 'NAICS Code', 'Existing Contract/Order Number', 'Extent Existing Contract/Order was Competed', 'Predominent Place of Performance', 'Anticipated Contract Type/Award Type', 'Anticipated Set Aside', 'Contracting Officer', ''];
const ROWS: unknown[][] = [
  ['FY27', 'Enhanced Testing Center (ETC) Support', 'Professional Services', 'TBD', 'Recompete', 'TBD', '$2.5-$5 Million', 46445, '561110 - Office Administrative Services', '1333BJ23C00281002', 'Sole Source 8(a)', 'TBD', 'TBD', 'TBD', 'Placeholder One one.placeholder@uspto.gov', ''],
  ['FY27', 'Interior Design Support Services ', 'Commercial Products/Services', 'Non-IT', 'Recompete', 'FY 2027 Q2', '$1-3 Million', 46626, '541611 - Administrative Management and General Management Consulting Services ', '1333BJ23P00050009', 'Full and Open Competition after the exclusion of Sources', 'Alexandria, VA', 'FFP', 'SB', 'Placeholder Two two.placeholder@uspto.gov', ''],
  ['FY27', 'ServiceRelevant Prior Art', 'Commercial Products/Services', 'Non-IT', 'New', 'TBD', '$1-3 Million', 'TBD ', '561210 - Facilities Support Services', 'N/A', 'N/A', 'TBD', 'TBD', 'SB', 'Placeholder Three three.placeholder@uspto.gov', ''],
  ['FY27', 'Records Management Support Re-Compete', 'Commercial Products/Services', 'Non-IT', 'Recompete', 'FY 2027 Q2', '$12-$15 Million', 46569, '519290-Internet Publishing', '1333BJ22F00270004', 'Full and Open Competition', 'Off-Site ', 'FFP', 'OTSB', 'Placeholder Four four.placeholder@uspto.gov', ''],
  ['FY27', 'Zero Trust Micro-Segmentation Solution', 'IT', 'IT', 'Recompete', 'TBD', 'Under $1M', 46419, '541519 - Other Computer Related Services', '1333BJ25F00280005', 'Full and Open Competition', 'Off-Site ', 'FFP', 'SB', 'Placeholder Five five.placeholder@uspto.gov', ''],
  ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
];
const grid = (rows: unknown[][]): WorkbookLike => ({ SheetNames: ['FY27-28'], sheet: () => rows });
const NOW = () => new Date('2025-06-01T12:00:00Z');

describe('field parsers', () => {
  it('value bands are bounds; "Under $1M" has only a max; anything else is unknown, never 0', () => {
    expect(usptoValue('$2.5-$5 Million')).toEqual({ min: 2.5e6, max: 5e6 });
    expect(usptoValue('$1-3 Million')).toEqual({ min: 1e6, max: 3e6 });
    expect(usptoValue('$3-$6Million')).toEqual({ min: 3e6, max: 6e6 });
    expect(usptoValue('$5 - $7 Million')).toEqual({ min: 5e6, max: 7e6 });
    expect(usptoValue('Under $1M')).toEqual({ max: 1e6 });
    expect(usptoValue('TBD')).toEqual({});
  });
  it('release quarter, NAICS, set-aside, place, officer and dates', () => {
    expect(usptoRelease('FY 2027 Q2')).toEqual({ fy: 'FY2027', quarter: 'Q2' });
    expect(usptoRelease('FY2027 Q1')).toEqual({ fy: 'FY2027', quarter: 'Q1' });
    expect(usptoRelease('TBD')).toEqual({});
    expect(usptoNaics('519290-Internet Publishing')).toEqual({ code: '519290', description: 'Internet Publishing' });
    expect(usptoNaics('TBD')).toEqual({});
    expect([usptoSetAside('SB'), usptoSetAside('OTSB'), usptoSetAside('8(a)'), usptoSetAside('TBD'), usptoSetAside('N/A')]).toEqual(['Small Business', 'Full & Open', '8(a)', undefined, undefined]);
    expect(usptoPlace('Alexandria, VA')).toEqual({ city: 'Alexandria', state: 'VA' });
    expect(usptoPlace('Off-Site ')).toEqual({});
    expect(usptoOfficer('Placeholder Two two.placeholder@uspto.gov')).toEqual({ name: 'Placeholder Two', email: 'two.placeholder@uspto.gov' });
    expect(usptoDate(46626)).toBe('2027-08-27');
    expect(usptoDate('TBD ')).toBeUndefined();
  });
});

describe('parseUsptoWorkbook + mapping', () => {
  const p = parseUsptoWorkbook(grid([HDR, ...ROWS]));
  it('reads every titled row and skips blank lines', () => {
    expect(p.unparsed).toEqual([]);
    expect(p.rows).toHaveLength(5);
  });
  it('maps the planned set-aside, place, POC and the existing contract; the CURRENT competition stays labelled text', () => {
    const r = usptoForecastToDbRow(p.rows[1], { syncedAt: '2025-06-01T12:00:00.000Z', sourceUrl: 'https://www.uspto.gov/x.xlsx' });
    expect(r).toMatchObject({
      source_agency: 'USPTO', bureau: 'U.S. Patent and Trademark Office', department: 'Department of Commerce', naics_code: '541611',
      fiscal_year: 'FY2027', anticipated_quarter: 'Q2', estimated_value_min: 1e6, estimated_value_max: 3e6, set_aside_type: 'Small Business',
      pop_city: 'Alexandria', pop_state: 'VA', poc_email: 'two.placeholder@uspto.gov', incumbent_contract_number: '1333BJ23P00050009',
    });
    expect(r.competition_type).toBeUndefined();
    expect(r.description).toContain('Current contract (not the planned acquisition) competed: Full and Open Competition after the exclusion of Sources.');
  });
  it('unknowns stay unknown: TBD set-aside, Off-Site place, N/A contract number', () => {
    const etc = usptoForecastToDbRow(p.rows[0], { syncedAt: 'x', sourceUrl: 'u' });
    expect(etc.set_aside_type).toBeNull();
    expect(etc.pop_state).toBeNull();
    const art = usptoForecastToDbRow(p.rows[2], { syncedAt: 'x', sourceUrl: 'u' });
    expect(art.incumbent_contract_number).toBeNull();
    expect(art.estimated_value_min).toBe(1e6);
  });
  it('a header that lost a required column fails loud', () => {
    expect(() => parseUsptoWorkbook(grid([HDR.map((h) => (h === 'Anticipated Set Aside' ? 'Set' : h)), ROWS[0]]))).toThrow(/header drift — missing setAside/);
    expect(() => parseUsptoWorkbook(grid([['nothing here']]))).toThrow(/no sheet carries the forecast header/);
  });
  it('external ids are unique: contract number when present, else description', () => {
    const ids = p.rows.map((r) => usptoForecastToDbRow(r, { syncedAt: 'x', sourceUrl: 'u' }).external_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('discovery + fetch (real xlsx round trip)', () => {
  const book = (): Buffer => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([HDR, ...ROWS]), 'FY27-28');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };
  const PAGE = '<a href="/sites/default/files/documents/FY26PrimeVendorList.pdf">x</a><a href="https://www.uspto.gov/sites/default/files/documents/USPTOProcurementForecastFY27-FY28.xlsx">Forecast</a>';
  it('finds the rotating workbook link on the vendor page', () => {
    expect(discoverUsptoForecastUrl(PAGE)).toBe('https://www.uspto.gov/sites/default/files/documents/USPTOProcurementForecastFY27-FY28.xlsx');
    expect(discoverUsptoForecastUrl('<a href="/docs/USPTOProcurementForecastFY28-FY29.xlsx">', USPTO_VENDOR_PAGE)).toBe('https://www.uspto.gov/docs/USPTOProcurementForecastFY28-FY29.xlsx');
    expect(discoverUsptoForecastUrl('<a href="/Small_Business_Core_Capabilities_Input_Form.xlsx">')).toBeNull();
  });
  it('fetches page then workbook and returns rows with the workbook URL as source', async () => {
    const buf = book();
    const f = async (url: string) => (url === USPTO_VENDOR_PAGE
      ? { ok: true, status: 200, text: async () => PAGE, arrayBuffer: async () => new ArrayBuffer(0) }
      : { ok: true, status: 200, text: async () => '', arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
    const out = await fetchUsptoForecastRows(usptoXlsxReader(XLSX as never), f, NOW);
    expect(out.rows).toHaveLength(5);
    expect(out.sourceUrl).toMatch(/USPTOProcurementForecastFY27-FY28\.xlsx$/);
    expect(out.rows.every((r) => r.last_synced_at === '2025-06-01T12:00:00.000Z')).toBe(true);
  });
  it('fails loud when the page no longer links a workbook, or the link is not an xlsx', async () => {
    const noLink = async () => ({ ok: true, status: 200, text: async () => '<p>moved</p>', arrayBuffer: async () => new ArrayBuffer(0) });
    await expect(fetchUsptoForecastRows(usptoXlsxReader(XLSX as never), noLink, NOW)).rejects.toThrow(/links no procurement forecast workbook/);
    const notXlsx = async (url: string) => ({ ok: true, status: 200, text: async () => PAGE, arrayBuffer: async () => new TextEncoder().encode(url === USPTO_VENDOR_PAGE ? '' : '<html>').buffer as ArrayBuffer });
    await expect(fetchUsptoForecastRows(usptoXlsxReader(XLSX as never), notXlsx, NOW)).rejects.toThrow(/not an xlsx/);
  });
});

describe('stays dark', () => {
  it('no agency identity resolves USPTO yet', () => {
    expect(resolveForecastAgencyIdentity('USPTO')).toBeNull();
  });
});
