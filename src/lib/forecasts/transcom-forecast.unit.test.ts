/**
 * USTRANSCOM procurement forecast adapter (coverage loop, DoD probe 2026-12-12). USTRANSCOM: $4.9B FY2025 obligations,
 * 0 forecast rows held. The source is an XLSX attached to a quarterly SAM.gov special notice. The fixture below copies the
 * live workbook's exact title line and headers (FY27-FY28 Q3 Rev1, "Updated 18 Nov 2026"); row values are real except
 * the contracting-officer names, which are placeholders.
 */
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  parseTranscomWorkbook, transcomRelease, transcomValue, transcomNaics, transcomDate, transcomForecastToDbRow,
  fetchTranscomForecastRows, findLatestTranscomForecastNotice, xlsxReader, publicFileUrl, type WorkbookLike, type SamReader,
} from './transcom-forecast';
import { resolveForecastAgencyIdentity } from './agency-identity';

const TITLE_LINE = ['USTRANSCOM Directorate of Acquisition - Procurement Forecast Updated 18 Nov 2026'];
const TRANSPORT_HDR = ['Current Contract or New Solicitation Number', 'Program/Contract Title', 'Division', 'Requirement Description', 'Anticipated Solicitation Release Date', 'NAICS Code', 'NAICS Desc', 'Incumbent CAGE Code', 'Incumbent Name', 'Contract Pricing Type', 'Mission Partner', 'Contract Type', 'Ultimate Completion Date', 'Projected Value Range', 'Extent Competed', 'Type of Set-aside', 'Contracting Officer', 'Contract Specialist'];
const IT_HDR = ['Current Contract Number', 'Program/Contract Title', 'Requirement Description', 'Anticipated Solicitation Release Date', 'Anticipated Acquisition Strategy', 'NAICS Code - Current', 'NAICS Desc - Current', 'Incumbent CAGE Code', 'Incumbent Name', 'Current Contract Pricing Type', 'Mission Partner', 'Current Contract Type', 'Current Contract Completion Date', 'Projected Value Range', 'Extent Competed - Current Contract', 'Type of Set-aside - Current Contract', 'Pre-Award Contracting Officer', 'Pre-Award Contract Specialist', 'Post-Award Contracting Officer', 'Post-Award Contract Specialist'];
const TRANSPORT_ROWS: unknown[][] = [
  ['HTC71122AC001', 'Air Ambulance BPA (CONUS)', 'TCAQ-C', 'Aeromedical Air Ambulance Services', 'FY27/Q2', '481211', 'NONSCHEDULED CHARTERED PASSENGER AIR TRANSPORTATION', '3Z3N2', 'AIRMED INTERNATIONAL, LLC', 'ORDER DEPENDENT', 'AMC', 'BPA', 46660, '$25M up to <$50M', 'FULL AND OPEN COMPETITION', 'SMALL BUSINESS SET ASIDE - TOTAL', 'Officer, Placeholder A CIV', 'Specialist, Placeholder B CIV'],
  ['HTC71122AC003', 'Air Ambulance BPA (CONUS)', 'TCAQ-C', 'Aeromedical Air Ambulance Services', 'FY27/Q2', '481211', 'NONSCHEDULED CHARTERED PASSENGER AIR TRANSPORTATION', '1HTW5', 'CSI AVIATION, INC.', 'ORDER DEPENDENT', 'AMC', 'BPA', 46660, '$25M up to <$50M', 'FULL AND OPEN COMPETITION', 'SMALL BUSINESS SET ASIDE - TOTAL', 'Officer, Placeholder A CIV', ''],
  ['HTC71124CC001', 'Air Terminal and Ground Handling Services in Central and South America', 'TCAQ-C', 'Air Terminal and Ground\r\nHandling Serivces', 'TBD', '488119', 'OTHER AIRPORT OPERATIONS', '6B700', 'MAYTAG AIRCRAFT LLC', 'FIRM FIXED PRICE', 'AMC', 'Contracts (other than IDIQ)', 47361, '$1M up to <$5M', 'COMPETED UNDER SAP', 'NO SET ASIDE USED.', 'Officer, Placeholder C CIV', ''],
  ['TBD', 'Commercial Patient Movement Services (CPMS)', 'TCAQ-C', 'Patient movement', 'FY28 Q3', '481211\r\n481212', 'NONSCHEDULED CHARTERED PASSENGER AIR TRANSPORTATION', '-', '-', 'TBD', 'AMC', 'TBD', '', 'TBD (IGCE in prog.)', 'TBD', 'TBD', 'Officer, Placeholder A CIV', ''],
  ['HTC71123CX001', 'Rail cars', 'TCAQ-C', 'Rail services', 'FY29/Q2', '33299', 'OTHER', '1ABC2', 'RAIL CO', 'FIRM FIXED PRICE', 'SDDC', 'Contracts (other than IDIQ)', 47000, '$100M and above', 'FULL AND OPEN COMPETITION', '-', 'Officer, Placeholder D CIV', ''],
  ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
];
const IT_ROWS: unknown[][] = [
  ['FA445222F0041', 'Global Air Transportation Execution System (GATES)', 'Provides for the continued sustainment, operations, and maintenance for GATES.', 'FY27/Q2', "USTRANSCOM's Commercial Solutions Opening", 541511, 'CUSTOM COMPUTER PROGRAMMING SERVICES', '1T1E5', 'ECS FEDERAL, LLC', 'FIRM FIXED PRICE', 'AMC', 'Orders/Calls under Other Agency Contracts', 46568, '$50M up to <$100M', 'FULL AND OPEN COMPETITION', '-', 'co.placeholder.civ@mail.mil', 'cs.placeholder.civ@mail.mil', '', ''],
  ['HTC71124FD007', 'Surface Transportation Initiative (STI)', 'Provides engineering services', 'FY28/Q1', '', 541512, 'COMPUTER SYSTEMS DESIGN SERVICES', '', 'SOLERITY, INC.', 'FIRM FIXED PRICE', 'ARTRANS G6', 'Orders/Calls under Other Agency Contracts', 47026, 'Less than $1M', 'FULL AND OPEN COMPETITION', '', 'co2.placeholder.civ@mail.mil', '', '', ''],
];

function grid(sheets: Record<string, unknown[][]>): WorkbookLike {
  return { SheetNames: Object.keys(sheets), sheet: (n) => sheets[n] };
}
const LIVE_SHAPE = () => grid({
  Transportation: [TITLE_LINE, TRANSPORT_HDR, ...TRANSPORT_ROWS],
  'Information Technology (TCAQ-D)': [TITLE_LINE, IT_HDR, ...IT_ROWS],
});
function xlsxBuffer(): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([TITLE_LINE, TRANSPORT_HDR, ...TRANSPORT_ROWS]), 'Transportation');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([TITLE_LINE, IT_HDR, ...IT_ROWS]), 'Information Technology (TCAQ-D)');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
const NOW = () => new Date('2025-06-01T12:00:00Z');
const NOTICE = { noticeId: '4720c1f01fd249cbbe1cf5bbf8191aec', fileUrls: ['https://sam.gov/api/prod/opps/v3/opportunities/resources/files/78292939cb4642c58c5dcefcb8a8d540/download'] };

describe('field parsers', () => {
  it('release quarter: FY27/Q2, FY28 Q3 and FY2029/Q1 parse; TBD stays unknown', () => {
    expect(transcomRelease('FY27/Q2')).toEqual({ fy: 'FY2027', quarter: 'Q2' });
    expect(transcomRelease('FY28 Q3')).toEqual({ fy: 'FY2028', quarter: 'Q3' });
    expect(transcomRelease('FY2029/Q1')).toEqual({ fy: 'FY2029', quarter: 'Q1' });
    expect(transcomRelease('TBD')).toEqual({});
  });
  it('value bands are stored as bounds; TBD is unknown, never 0', () => {
    expect(transcomValue('Less than $1M')).toEqual({ max: 1e6 });
    expect(transcomValue('$5M up to <$25M')).toEqual({ min: 5e6, max: 25e6 });
    expect(transcomValue('$100M and above')).toEqual({ min: 100e6 });
    expect(transcomValue('TBD (IGCE in prog.)')).toEqual({});
  });
  it('NAICS: every 6-digit code; a 5-digit value is not a code', () => {
    expect(transcomNaics('481211\r\n481212')).toEqual(['481211', '481212']);
    expect(transcomNaics(541511)).toEqual(['541511']);
    expect(transcomNaics('33299')).toEqual([]);
  });
  it('dates: Excel serials and m/d/yyyy → ISO; anything else unknown', () => {
    expect(transcomDate(46660)).toBe('2027-09-30');
    expect(transcomDate('9/30/2028')).toBe('2028-09-30');
    expect(transcomDate('')).toBeUndefined();
  });
});

describe('parseTranscomWorkbook', () => {
  const p = parseTranscomWorkbook(LIVE_SHAPE());
  it('reads both sheets by header, skips blank lines, and records the edition date', () => {
    expect(p.sheets).toEqual([{ name: 'Transportation', rows: 5 }, { name: 'Information Technology (TCAQ-D)', rows: 2 }]);
    expect(p.unparsed).toEqual([]);
    expect(p.updatedAsOf).toBe('18 Nov 2026');
  });
  it('keeps one row per BPA holder (same title, different contract numbers)', () => {
    expect(p.rows.filter((r) => r.title === 'Air Ambulance BPA (CONUS)').map((r) => r.contractNumber)).toEqual(['HTC71122AC001', 'HTC71122AC003']);
  });
  it('TBD / "-" cells are unknown: no contract number, incumbent, quarter or value', () => {
    const cpms = p.rows.find((r) => r.title.startsWith('Commercial Patient'))!;
    expect(cpms).toMatchObject({ contractNumber: undefined, incumbentName: undefined, fiscalYear: 'FY2028', quarter: 'Q3', valueMin: undefined, valueMax: undefined });
    expect(p.rows.find((r) => r.title.startsWith('Air Terminal'))!.fiscalYear).toBeUndefined();
  });
  it('a header that lost a required column fails loud (layout drift)', () => {
    const drifted = grid({ Transportation: [TITLE_LINE, TRANSPORT_HDR.map((h) => (h === 'Projected Value Range' ? 'Value' : h)), TRANSPORT_ROWS[0]] });
    expect(() => parseTranscomWorkbook(drifted)).toThrow(/header drift — missing value/);
  });
  it('a data line with content but no title is reported, not dropped', () => {
    const p2 = parseTranscomWorkbook(grid({ T: [TRANSPORT_HDR, ['HTC1', '', 'TCAQ-C', 'x', 'FY27/Q2', '481211']] }));
    expect(p2.unparsed).toHaveLength(1);
  });
});

describe('transcomForecastToDbRow', () => {
  const p = parseTranscomWorkbook(LIVE_SHAPE());
  const row = (t: string, i = 0) => transcomForecastToDbRow(p.rows.filter((r) => r.title === t)[i], { syncedAt: '2025-06-01T12:00:00.000Z', noticeId: NOTICE.noticeId });
  it('maps a transportation row with its incumbent, end date, value band and named contracting officer', () => {
    expect(row('Air Ambulance BPA (CONUS)')).toMatchObject({
      source_agency: 'USTRANSCOM', source_type: 'sam_special_notice_xlsx', source_url: 'https://sam.gov/opp/4720c1f01fd249cbbe1cf5bbf8191aec/view',
      bureau: 'U.S. Transportation Command', contracting_office: 'USTRANSCOM Directorate of Acquisition (TCAQ-C)', program_office: 'AMC',
      naics_code: '481211', fiscal_year: 'FY2027', anticipated_quarter: 'Q2', performance_end_date: '2027-09-30',
      estimated_value_min: 25e6, estimated_value_max: 50e6, incumbent_name: 'AIRMED INTERNATIONAL, LLC', incumbent_contract_number: 'HTC71122AC001',
      poc_name: 'Officer, Placeholder A CIV', poc_email: null, status: 'forecasted',
    });
  });
  it('the CURRENT contract set-aside / competition is text, never the planned set_aside_type', () => {
    const r = row('Air Ambulance BPA (CONUS)');
    expect(r.set_aside_type).toBeUndefined();
    expect(r.competition_type).toBeUndefined();
    expect(r.contract_type).toBeUndefined();
    expect(r.description).toBe('Aeromedical Air Ambulance Services. Current contract (not the planned acquisition): contract type BPA; competition FULL AND OPEN COMPETITION; set-aside SMALL BUSINESS SET ASIDE - TOTAL.');
  });
  it('an IT row carries its acquisition strategy and an email contracting officer', () => {
    const r = row('Global Air Transportation Execution System (GATES)');
    expect(r).toMatchObject({ naics_code: '541511', poc_email: 'co.placeholder.civ@mail.mil', poc_name: null, estimated_value_min: 50e6, estimated_value_max: 100e6 });
    expect(r.description).toContain("Anticipated acquisition strategy: USTRANSCOM's Commercial Solutions Opening.");
  });
  it('external ids: contract number when present (survives editions), else sheet + title; all unique', () => {
    const ids = p.rows.map((r) => transcomForecastToDbRow(r, { syncedAt: 'x', noticeId: 'n' }).external_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => String(id).startsWith('USTRANSCOM-'))).toBe(true);
  });
});

describe('fetchTranscomForecastRows (real xlsx round trip)', () => {
  const ok = (buf: Buffer) => async () => ({ ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
  it('downloads the attachment, parses both sheets and stamps the sync time', async () => {
    const out = await fetchTranscomForecastRows(NOTICE, xlsxReader(XLSX as never), ok(xlsxBuffer()), NOW);
    expect(out.rows).toHaveLength(7);
    expect(out.updatedAsOf).toBe('18 Nov 2026');
    expect(out.rows.every((r) => r.last_synced_at === '2025-06-01T12:00:00.000Z')).toBe(true);
    expect(out.rows.find((r) => r.title === 'Surface Transportation Initiative (STI)')).toMatchObject({ performance_end_date: '2028-09-30', estimated_value_max: 1e6, estimated_value_min: null });
  });
  it('skips a non-workbook attachment and uses the workbook', async () => {
    const bodies = [Buffer.from('%PDF-1.7 cover letter'), xlsxBuffer()];
    let i = 0;
    const f = async () => { const b = bodies[i++]; return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }; };
    const out = await fetchTranscomForecastRows({ ...NOTICE, fileUrls: ['https://sam.gov/a', 'https://sam.gov/b'] }, xlsxReader(XLSX as never), f, NOW);
    expect(out.rows).toHaveLength(7);
  });
  it('fails loud on HTTP error and when no attachment is the forecast workbook', async () => {
    await expect(fetchTranscomForecastRows(NOTICE, xlsxReader(XLSX as never), async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }), NOW)).rejects.toThrow(/HTTP 404/);
    await expect(fetchTranscomForecastRows(NOTICE, xlsxReader(XLSX as never), ok(Buffer.from('%PDF')), NOW)).rejects.toThrow(/no forecast workbook/);
  });
  it('never sends an api_key a stored URL may carry', () => {
    expect(publicFileUrl('https://sam.gov/api/prod/opps/v3/opportunities/resources/files/x/download?api_key=SECRET&token=')).toBe('https://sam.gov/api/prod/opps/v3/opportunities/resources/files/x/download?token=');
  });
});

describe('findLatestTranscomForecastNotice (reads our synced SAM row, never live SAM)', () => {
  function reader(data: Array<Record<string, unknown>> | null, error: { message: string } | null = null) {
    const calls: string[] = [];
    const chain = {
      ilike: (c: string, v: string) => { calls.push(`ilike ${c} ${v}`); return chain; },
      eq: (c: string, v: unknown) => { calls.push(`eq ${c} ${String(v)}`); return chain; },
      order: (c: string) => { calls.push(`order ${c}`); return chain; },
      range: async (a: number, b: number) => { calls.push(`range ${a}-${b}`); return { data, error }; },
    };
    const db: SamReader = { from: (t) => { calls.push(`from ${t}`); return { select: () => chain }; } };
    return { db, calls };
  }
  it('picks the newest held notice that has an attachment (string or object form)', async () => {
    const { db, calls } = reader([
      { notice_id: 'new', title: 'USTRANSCOM Procurement Forecast FY28 Q1', posted_date: '2025-02-01', attachments: [{ _no_attachments: true }] },
      { notice_id: '4720c1f01fd249cbbe1cf5bbf8191aec', title: 'USTRANSCOM Procurement Forecast FY27-FY28 Quarter 3 Rev1', posted_date: '2024-11-20', attachments: [{ url: NOTICE.fileUrls[0], name: 'Procurement_Forecast_18+Nov+26_Final.xlsx' }] },
    ]);
    const n = await findLatestTranscomForecastNotice(db);
    expect(n).toMatchObject({ noticeId: '4720c1f01fd249cbbe1cf5bbf8191aec', fileUrls: NOTICE.fileUrls });
    expect(calls).toEqual(['from sam_opportunities', 'ilike title USTRANSCOM Procurement Forecast%', 'eq notice_type Special Notice', 'order posted_date', 'range 0-4']);
  });
  it('fails loud when no notice is held or the read errors', async () => {
    await expect(findLatestTranscomForecastNotice(reader([]).db)).rejects.toThrow(/No USTRANSCOM Procurement Forecast/);
    await expect(findLatestTranscomForecastNotice(reader(null, { message: 'boom' }).db)).rejects.toThrow(/lookup failed: boom/);
  });
});

describe('stays dark', () => {
  it('no agency identity resolves USTRANSCOM yet (an identity before rows load would call an empty corpus covered)', () => {
    expect(resolveForecastAgencyIdentity('USTRANSCOM')).toBeNull();
  });
});
