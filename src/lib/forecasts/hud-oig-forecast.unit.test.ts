/**
 * HUD OIG forecast (dark). Grids mirror the live workbook measured 2026-12-13 (HUD-OIG-Forecast.xlsx, October 2026).
 */
import { describe, it, expect } from 'vitest';
import {
  parseHudOigWorkbook, hudOigForecastToDbRow, hudSlashDate, fiscalYearOf, hudOigSetAside, discoverHudOigForecastUrl,
} from './hud-oig-forecast';
import type { WorkbookLike } from './hud-forecast';

const HEADER = ['Title', 'Project/Service Description', 'NAICS Code', 'Current Vendor', 'Office', 'Requirement Type', 'Contract',
  'Req Start Date', 'Total Period of Performance', 'Annual Cost', 'Award Type', 'Competition Type', 'COR Name', 'COR Email', 'Product or Service'];
const ROWS: unknown[][] = [
  ['AS0580', 'Appraisal Services', '513210', null, 'Office of Evaluations', 'New', null, '08/01/2027', '08/31/2028', 75000, 'Not Applicable', 'Firm Fixed Price', 'Mitchell, Jennifer', 'JMitchell@hudoig.gov', 'Product'],
  ['AS0592', 'Artificial Intelligence Investment', '541611', 'TBD', 'Office of Information Technology', 'Recurring (Non Option)', 'GPC', '10/01/2027', null, 2000000, 'Small Business', 'NASA SEWP', 'X, Y', 'x@hudoig.gov', 'Service'],
  ['AS0601', 'Backup Storage', '', 'Veam / Exagrid', 'Office of Information Technology', 'Final Option', '20342825F00006', '07/01/2027', null, '', 'HUB Zone', '', '', '', 'Product'],
];
const wb = (rows: unknown[][] = ROWS, header: unknown[] = HEADER): WorkbookLike => ({
  SheetNames: ['HUD OIG Forecast'],
  sheet: () => [['U.S. Department of Housing and Urban Development Forecast of Contracting Opportunities\r\nOffice of Inspector General'], header, ...rows],
});

describe('HUD OIG forecast', () => {
  it('parses rows keyed by the OIG code; annual cost is not a contract value', () => {
    const { rows, unparsed } = parseHudOigWorkbook(wb());
    expect(unparsed).toEqual([]);
    expect(rows.map((r) => r.code)).toEqual(['AS0580', 'AS0592', 'AS0601']);
    const db = hudOigForecastToDbRow(rows[0], { syncedAt: '2025-06-01T13:00:00Z', sourceUrl: 'https://www.hud.gov/x.xlsx' });
    expect(db).toMatchObject({
      source_agency: 'HUD', external_id: 'HUD-OIG-AS0580', title: 'Appraisal Services', bureau: 'HUD Office of Inspector General',
      contracting_office: 'Office of Evaluations', naics_code: '513210', fiscal_year: 'FY2027', anticipated_quarter: 'Q4',
      anticipated_award_date: '2027-08-01', set_aside_type: null,
      estimated_value_min: null, estimated_value_max: null, estimated_value_range: null,
    });
    expect(String(db.description)).toContain('Annual cost (as published, not a contract value): $75,000.');
  });
  it('TBD vendor, GPC and Not Applicable stay unknown; October starts the next fiscal year', () => {
    const [, ai, backup] = parseHudOigWorkbook(wb()).rows;
    expect(ai.vendor).toBeUndefined();
    expect(ai.contractNumber).toBeUndefined();
    expect(ai.fiscalYear).toBe('FY2028');
    expect(ai.setAside).toBe('Small Business');
    expect(backup).toMatchObject({ vendor: 'Veam / Exagrid', contractNumber: '20342825F00006', setAside: 'HUBZone', naicsCode: undefined, annualCost: undefined });
    expect(hudOigSetAside('Not Applicable')).toBeUndefined();
    expect(hudSlashDate('6/1/2026')).toBe('2026-06-01');
    expect(hudSlashDate('13/1/2026')).toBeUndefined();
    expect(fiscalYearOf('2027-09-30')).toBe('FY2027');
  });
  it('fails loud on header drift and flags a data line without a code', () => {
    expect(() => parseHudOigWorkbook(wb(ROWS, HEADER.map((h) => (h === 'Award Type' ? 'Set Aside' : h))))).toThrow(/missing awardType/);
    expect(parseHudOigWorkbook(wb([['', 'Untitled thing', '541611', '', 'Office of Audit', 'New']])).unparsed).toHaveLength(1);
  });
  it('picks the OIG workbook link only', () => {
    expect(discoverHudOigForecastUrl('<a href="/d/HUD-Forecast-FY27-28.xlsx">x</a><a href="/d/HUD-OIG-Forecast.xlsx">y</a>'))
      .toBe('https://www.hud.gov/d/HUD-OIG-Forecast.xlsx');
    expect(discoverHudOigForecastUrl('<a href="/d/HUD-Forecast-FY27-28.xlsx">x</a>')).toBeNull();
  });
});
