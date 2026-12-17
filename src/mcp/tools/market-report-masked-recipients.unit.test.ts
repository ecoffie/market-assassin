/**
 * #3518 — a USAspending masked-recipient placeholder is not a competitor.
 *
 * Production (2026-12-17, probe report-army-484230): "FOREIGN AWARDEES (UNDISCLOSED)" ($8.3M) was ranked among
 * "the incumbents you would be up against" on the hosted report. The fixture below is that report's recipient
 * category shape: real vendors plus the placeholder. The list must hold only real vendors, and the placeholder's
 * dollars must be disclosed beside it, never dropped.
 */
import { describe, it, expect } from 'vitest';
import { splitMaskedRecipients, mergeMaskedRecipients } from './market-report';
import { renderMarketReportHtml } from '@/lib/market/market-report-html';

const ARMY_484230_RECIPIENTS = [
  { recipient_name: 'CRST INTERNATIONAL INC', recipient_uei: 'AAA111', total_obligated: 41_200_000 },
  { recipient_name: 'FOREIGN AWARDEES (UNDISCLOSED)', recipient_uei: null, total_obligated: 8_300_000 },
  { recipient_name: 'MERCER TRANSPORTATION CO', recipient_uei: 'BBB222', total_obligated: 6_100_000 },
];

describe('market report — masked recipients are never competitors (#3518)', () => {
  it('splits the placeholder out of the contractor list and discloses its dollars', () => {
    const { contractors, masked } = splitMaskedRecipients(ARMY_484230_RECIPIENTS);
    expect(contractors.map((c) => c.recipient_name)).toEqual(['CRST INTERNATIONAL INC', 'MERCER TRANSPORTATION CO']);
    expect(masked).toEqual({ count: 1, total_obligated: 8_300_000, names: ['FOREIGN AWARDEES (UNDISCLOSED)'] });
  });

  it('no placeholder → no disclosure (null, not an empty object)', () => {
    expect(splitMaskedRecipients([ARMY_484230_RECIPIENTS[0]]).masked).toBeNull();
  });

  it('a placeholder with no dollar figure discloses an unknown amount, never $0', () => {
    expect(splitMaskedRecipients([{ recipient_name: 'FOREIGN AWARDEES (UNDISCLOSED)', total_obligated: null }]).masked?.total_obligated).toBeNull();
  });

  it('the hosted page lists only real vendors and states the masked dollars', () => {
    const { contractors, masked } = splitMaskedRecipients(ARMY_484230_RECIPIENTS);
    const html = renderMarketReportHtml({
      subject: '484230', generated_at: '2026-12-17T00:00:00.000Z',
      summary: {
        subject: '484230', axis: 'naics', total_market: 120_000_000, naics_count: 1, top_psc: null, buying_agencies: 1,
        top_contractors: contractors.length, recompetes: 0, forecasts: 0, contacts: 0, size_tiers: null, undercount_note: null,
      },
      sections: {
        market_size: null, top_agencies: [], competition: { contractors, masked_recipients: masked },
        recompetes: { contracts: [] }, forecasts: { forecasts: [] }, contacts: null, agency_detail: null, set_aside_gap: null,
      },
      _meta: { degraded: false, sections_grounded: 1, sections_total: 6 },
    } as never);
    const table = html.slice(html.indexOf('Competitive landscape'), html.indexOf('</table>', html.indexOf('Competitive landscape')));
    expect(table).toContain('CRST INTERNATIONAL INC');
    expect(table).not.toContain('FOREIGN AWARDEES');
    expect(html).toMatch(/Not listed: \$8\.3M reported under \u201cFOREIGN AWARDEES \(UNDISCLOSED\)\u201d/);
  });

  it('merging per-state reports keeps the disclosure; an unknown amount stays unknown', () => {
    const a = { count: 1, total_obligated: 8_300_000, names: ['FOREIGN AWARDEES (UNDISCLOSED)'] };
    const b = { count: 2, total_obligated: 1_000_000, names: ['FOREIGN AWARDEES (UNDISCLOSED)', 'MULTIPLE RECIPIENTS'] };
    expect(mergeMaskedRecipients([a, null, b])).toEqual({ count: 3, total_obligated: 9_300_000, names: ['FOREIGN AWARDEES (UNDISCLOSED)', 'MULTIPLE RECIPIENTS'] });
    expect(mergeMaskedRecipients([a, { ...b, total_obligated: null }])?.total_obligated).toBeNull();
    expect(mergeMaskedRecipients([null, undefined])).toBeNull();
  });
});
