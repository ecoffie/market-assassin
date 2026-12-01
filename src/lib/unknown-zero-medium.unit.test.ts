/**
 * Unknown is never zero (CLAUDE.md rule 5; audit 2026-11-29, PR-B). Each case is a number that reached a customer as
 * 0 / $0 / "no history" when the source did not report it or the lookup was degraded.
 */
import { describe, it, expect } from 'vitest';
import { activityCounts } from '@/lib/gov-buyer/market-research';
import { buildSupplierActivation } from '@/lib/gov-buyer/supplier-activation';
import { reportedAmount } from '@/lib/usaspending/award-detail';
import { predecessorAnchorValue } from '@/lib/opportunities/opp-intel';
import { renderBuyingOffices } from '@/lib/chat/record-render';

describe('market research: a degraded activity lookup is unknown, not zero', () => {
  it('row → its numbers; no row in a healthy lookup → measured 0; no row while degraded → null', () => {
    expect(activityCounts({ totalObligated: 5, awardCount: 2, distinctAgencyCount: 1 }, true)).toEqual({ totalObligated: 5, awardCount: 2, distinctAgencyCount: 1 });
    expect(activityCounts(null, false)).toEqual({ totalObligated: 0, awardCount: 0, distinctAgencyCount: 0 });
    expect(activityCounts(null, true)).toEqual({ totalObligated: null, awardCount: null, distinctAgencyCount: null });
  });
  it('supplier outreach never says "no federal award history" for an unknown firm', () => {
    const firm = (awardCount: number | null, totalObligated: number | null) => ({
      uei: 'SYNTHUEI0001', legalBusinessName: 'Example Co', cageCode: null, city: 'Norfolk', state: 'VA', samUrl: 'https://sam.gov/x',
      pocName: null, certifications: [], primaryNaics: '561210', registrationStatus: 'Active', registrationExpiry: null,
      totalObligated, awardCount, distinctAgencyCount: awardCount, lastActionDate: null, score: 50, tier: 'emerging', sizeStatus: null,
    });
    const run = (awardCount: number | null, totalObligated: number | null) => buildSupplierActivation({
      research: { businesses: [firm(awardCount, totalObligated)] } as never, history: null, naics: '561210',
    }).candidates[0];
    expect(run(null, null).relevantPastPerformance).toBe('Award history could not be checked right now');
    expect(run(null, null).awardCount).toBeNull();
    expect(run(0, 0).relevantPastPerformance).toBe('No federal award history on record');
    expect(run(3, 1200).relevantPastPerformance).toBe('3 federal awards, $1,200 obligated');
  });
});

describe('award detail: an absent total_obligation is not reported, never $0', () => {
  it('reportedAmount keeps real values (0 included) and nulls absent ones', () => {
    expect(reportedAmount(undefined)).toBeNull();
    expect(reportedAmount(null)).toBeNull();
    expect(reportedAmount('')).toBeNull();
    expect(reportedAmount('abc')).toBeNull();
    expect(reportedAmount(0)).toBe(0);
    expect(reportedAmount('1250.5')).toBe(1250.5);
  });
  it('the M-Estimate anchor treats a not-reported obligation as no anchor (Number(null) would be 0)', () => {
    expect(predecessorAnchorValue({ obligated: null })).toBeNull();
    expect(predecessorAnchorValue({ obligated: undefined })).toBeNull();
    expect(predecessorAnchorValue({ obligated: 0 })).toBe(0);
    expect(predecessorAnchorValue({ obligated: 42 })).toBe(42);
  });
});

describe('buying offices table: an unreported award count reads "not reported", never 0', () => {
  it('the Awards column', () => {
    const r = renderBuyingOffices({
      scope: { naics: ['5613'], window: 'FY2024-FY2026' },
      offices: [{ office_name: 'EXAMPLE OFFICE', office_code: 'SYN001', agency: 'Department of Defense', sub_agency: 'Department of the Navy', obligated: 1000, share_pct: 100 }],
      totals: { obligated: 1000, award_count: null, office_count: 1 },
      notes: [], _meta: {},
    })!;
    expect(r.text).toMatch(/^\| 1\. Example Office \(SYN001\) \| \$1K \| 100% \| not reported \| Department of the Navy \|$/m);
    expect(r.text).not.toMatch(/\| 100% \| 0 \|/);
  });
});
