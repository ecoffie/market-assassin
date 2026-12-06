/**
 * The memo's Finding follows the engine's three-valued determination, never the deprecated boolean; a degraded
 * result is never cached; "Date prepared" is today (gov-buyer audit 2026-11-30, PR A: #1, #11, #13).
 */
import { describe, it, expect } from 'vitest';
import { findingLead, buildMemoModel } from './memo-model';
import { isCacheableResult, type MarketResearchResult } from './market-research';

const base = { capableDepth: 1, marketDepth: 3, ruleOfTwoDetermination: 'undetermined' as const, dataDegraded: false, sampleCoverage: 0.4, sizeStatusCoverage: 1, smallStatusException: 0, eligiblePopulation: 40 as number | null };

describe('findingLead: MET / NOT MET / UNDETERMINED from ruleOfTwoDetermination (#1)', () => {
  it('a degraded lookup reads UNDETERMINED with its reason, never NOT MET', () => {
    const t = findingLead({ ...base, dataDegraded: true });
    expect(t).toMatch(/award history \(capability\) could not be assessed because the award-history lookup was unavailable/);
    expect(t).toMatch(/Rule of Two is UNDETERMINED/);
    expect(t).not.toMatch(/NOT MET/);
    expect(t).toMatch(/not a finding that fewer than two capable small businesses exist/);
  });
  it('a degraded lookup prints no capable count and no "emerging" split (unknown is never zero)', () => {
    const t = findingLead({ ...base, dataDegraded: true, capableDepth: 0, marketDepth: 4 });
    expect(t).not.toMatch(/identified 0/);
    expect(t).not.toMatch(/without proven performance/);
    expect(t).not.toMatch(/demonstrated capability/);
    expect(t).toMatch(/SAM lists 40 active registered small businesses eligible/);
    // an unknown population is not printed as a number either
    const u = findingLead({ ...base, dataDegraded: true, capableDepth: 0, eligiblePopulation: null });
    expect(u).not.toMatch(/\b0\b/);
    expect(u).toMatch(/could not be assessed/);
  });
  it('a partial evaluation reads UNDETERMINED (the old memo printed NOT MET for ruleOfTwoMet=false)', () => {
    const t = findingLead(base);
    expect(t).toMatch(/UNDETERMINED: not every eligible firm could be evaluated/);
    expect(t).not.toMatch(/NOT MET/);
  });
  it('an unresolved size exception is named as the reason', () => {
    expect(findingLead({ ...base, sampleCoverage: 1, smallStatusException: 2 })).toMatch(/size status for this NAICS is an SBA exception or not stated/);
  });
  it('emerging firms are described as the memo table labels them, not as having no proven performance anywhere', () => {
    // After the NAICS-work rule a firm with awards in OTHER codes is demoted to emerging, so "without proven
    // performance" would be false for it. The Finding must match the table: limited or no award history in THIS NAICS.
    const t = findingLead({ ...base, capableDepth: 4, marketDepth: 6, ruleOfTwoDetermination: 'met' });
    expect(t).toMatch(/plus 2 emerging firms with limited or no award history in this NAICS that do not count toward the Rule of Two/);
    expect(t).not.toMatch(/without proven performance/);
  });
  it('met and not_met read as before, with the count the determination is based on (capable depth)', () => {
    const met = findingLead({ ...base, capableDepth: 4, marketDepth: 6, ruleOfTwoDetermination: 'met' });
    expect(met).toMatch(/^Market research identified 4 small businesses with demonstrated capability .*plus 2 emerging firms .*Rule of Two is MET/);
    const notMet = findingLead({ ...base, capableDepth: 1, marketDepth: 1, ruleOfTwoDetermination: 'not_met', sampleCoverage: 1 });
    expect(notMet).toMatch(/identified 1 small business with demonstrated capability .*Every eligible firm was evaluated\. .*Rule of Two is NOT MET/);
  });
});

describe('caching (#11)', () => {
  it('a degraded result is never cached; an empty result is not either', () => {
    expect(isCacheableResult({ marketDepth: 5, dataDegraded: true })).toBe(false);
    expect(isCacheableResult({ marketDepth: 0, dataDegraded: false })).toBe(false);
    expect(isCacheableResult({ marketDepth: 5, dataDegraded: false })).toBe(true);
  });
});

describe('Date prepared is today, never the data sync date (#13)', () => {
  it('uses the clock, not dataAsOf', () => {
    const research = {
      query: { naics: '561720' }, marketDepth: 0, capableDepth: 0, ruleOfTwoDetermination: 'undetermined', ruleOfTwoConclusive: false, ruleOfTwoMet: null,
      dataDegraded: true, sampleCoverage: null, sizeStatusCoverage: 1, smallStatusException: 0, smallStatusY: 0, smallStatusN: 0, smallStatusUnknown: 0,
      counts: { active_performer: 0, capable: 0, emerging: 0, registered_only: 0 }, registeredOnlyCount: 0, businesses: [], caveats: [],
      dataAsOf: '2020-01-02T00:00:00Z', eligiblePopulation: null, matchingUeiCount: null, sampleSize: 0,
    } as unknown as MarketResearchResult;
    const m = buildMemoModel({ research, ctx: null, req: { naics: '561720' } as never, preparedBy: 'co@example.gov', includeEmerging: false, now: new Date('2026-11-30T12:00:00Z') });
    expect(m.datePrepared).toBe('November 30, 2026');
    expect(JSON.stringify(m)).not.toMatch(/2020/);
  });
});
