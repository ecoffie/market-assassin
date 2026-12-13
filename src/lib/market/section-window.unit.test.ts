/**
 * #3420 (self-check 2026-12-13, production 1d07c1c7): generate_market_report {naics: 484230, agency: Department of the
 * Army} showed "Who is buying: Department of the Army $125.7M" under a "$109.9M FY2026 … Total market (all agencies)"
 * headline, and "Data and sources" listed no window for Who is buying, Leading contractors or competition.
 * The headline is 1 fiscal year (codeMarketSize); the tables are the shared 3-FY spend query (MARKET_SPEND_WINDOW).
 */
import { describe, it, expect } from 'vitest';
import { checkSectionsAgainstTotal, fiscalYearsOf, sameFiscalWindow } from './section-window';
import { provenanceRows, renderMarketReportHtml } from './market-report-html';
import { FULL_REPORT } from './__fixtures__/market-report-full';

const HEADLINE = 'FY2026 (1 complete fiscal year · all awards coded NAICS 484230)';
const SECTIONS = { label: 'FY2023–2025 (3 fiscal years)', source: 'USASpending.gov award records', scope: 'awarding agency: Department of the Army' };

describe('section windows', () => {
  it('reads the fiscal years a window label names', () => {
    expect(fiscalYearsOf('FY2023–2025 (3 fiscal years)')).toEqual([2023, 2024, 2025]);
    expect(fiscalYearsOf(HEADLINE)).toEqual([2026]);
    expect(fiscalYearsOf('FY23-25')).toEqual([]);
    expect(sameFiscalWindow(HEADLINE, SECTIONS.label)).toBe(false);
    expect(sameFiscalWindow('FY2026 (1 complete fiscal year)', 'FY2026')).toBe(true);
    expect(sameFiscalWindow(null, SECTIONS.label)).toBeNull();
  });

  it('the Army case: a buyer above the headline over a DIFFERENT window is explained, naming both windows', () => {
    const c = checkSectionsAgainstTotal({ totalMarket: 109_900_000, headlineWindow: HEADLINE, sectionsWindow: SECTIONS, agencyAmounts: [125_700_000] });
    expect(c).toMatchObject({ same_window: false, exceeds_total: true, max_section_amount: 125_700_000 });
    expect(c.note).toMatch(/FY2023–2025 \(3 fiscal years\).*Department of the Army.*FY2026.*not comparable/);
  });

  it('the same window with a buyer above the total is flagged as a disagreement, never silent', () => {
    const c = checkSectionsAgainstTotal({ totalMarket: 100, headlineWindow: 'FY2023–2025 (3 fiscal years)', sectionsWindow: SECTIONS, agencyAmounts: [150] });
    expect(c.same_window).toBe(true);
    expect(c.note).toMatch(/exceeds the headline total for the same window.*unverified/);
  });

  it('an unreadable window is never claimed to be the same window (Reviewer A on #3428)', () => {
    for (const headlineWindow of ['3 fiscal years', 'FY23-25', null]) {
      const c = checkSectionsAgainstTotal({ totalMarket: 109_900_000, headlineWindow, sectionsWindow: SECTIONS, agencyAmounts: [125_700_000] });
      expect(c.same_window).toBeNull();
      expect(c.exceeds_total).toBe(true);
      expect(c.note).not.toMatch(/same window/);
      expect(c.note).toMatch(/FY2023–2025 \(3 fiscal years\).*periods may differ.*may not be comparable/);
    }
  });

  it('no note when every buyer is within the total, or the total is unknown (unknown is never 0)', () => {
    expect(checkSectionsAgainstTotal({ totalMarket: 200, headlineWindow: HEADLINE, sectionsWindow: SECTIONS, agencyAmounts: [150, 20] }).note).toBeNull();
    const unknown = checkSectionsAgainstTotal({ totalMarket: null, headlineWindow: HEADLINE, sectionsWindow: SECTIONS, agencyAmounts: [150] });
    expect(unknown.exceeds_total).toBe(false);
    expect(unknown.note).toBeNull();
  });
});

describe('the report names every money section\'s window and source', () => {
  const armyReport = () => {
    const payload = structuredClone(FULL_REPORT.payload) as unknown as Parameters<typeof renderMarketReportHtml>[0];
    payload.summary.size_tiers = []; // the NAICS axis has no size tiers — the case the self-check caught
    payload.summary.total_market = 109_900_000;
    payload.summary.sections_window = SECTIONS;
    payload.summary.section_total_check = checkSectionsAgainstTotal({ totalMarket: 109_900_000, headlineWindow: HEADLINE, sectionsWindow: SECTIONS, agencyAmounts: [125_700_000] });
    payload.sections.top_agencies = [{ name: 'Department of the Army', amount: 125_700_000 }];
    return payload;
  };

  it('Data and sources lists Who is buying and Competitive landscape with the window and source', () => {
    const rows = provenanceRows(armyReport());
    for (const section of ['Who is buying', 'Competitive landscape']) {
      const row = rows.find((r) => r.section === section);
      expect(row, section).toBeDefined();
      expect(row!.window).toContain('FY2023–2025 (3 fiscal years)');
      expect(row!.window).toContain('awarding agency: Department of the Army');
      expect(row!.source).toContain('USASpending.gov award records');
    }
  });

  it('the rendered page names the window in both sections and explains the buyer above the headline', () => {
    const html = renderMarketReportHtml(armyReport());
    expect(html).toMatch(/Top federal buying sub-agencies by obligated dollars[^<]*FY2023–2025 \(3 fiscal years\)/);
    expect(html).toMatch(/Leading contractors by obligated dollars[^<]*FY2023–2025 \(3 fiscal years\)/);
    expect(html).toMatch(/different periods, so a buyer here can exceed the headline/);
  });
});
