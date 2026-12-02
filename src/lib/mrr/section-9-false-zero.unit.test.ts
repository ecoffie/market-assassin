/**
 * MRR audit 2026-11-30, M4 + M5 (§9 award history).
 *
 * M4: the award search returns at most 25 rows and the agency/scope check runs AFTER it, so "rows came back, none
 *     confirmed" used to print a measured zero ("No matching award history found"). The agency check also used raw
 *     substring containment, so a requirement for "VA" matched "NAVAL SEA SYSTEMS COMMAND".
 * M5: a full page of 25 office awards was printed as "25 award(s) made by contracting office X" and repeated by the
 *     decision brief as the office's count. It is the 25 largest, never a total.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => ({ impl: null as null | ((t: string, a: Record<string, unknown>) => unknown) }));

vi.mock('./mindy-client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    callTool: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      const result = calls.impl ? calls.impl(tool, args) : undefined;
      const evidence = { source: `Mindy MCP ${tool}`, retrievedAt: new Date().toISOString(), query: args };
      if (result instanceof Error) return { tool, args, evidence, error: result.message, ok: false };
      return { tool, args, evidence, result, ok: true };
    }),
  };
});

import { buildSection9, checkAgencyConsistency, containsWords, SECTION9_AWARD_LIMIT } from './section-9-history';
import { buildDecisionBrief } from './decision-brief';
import { evidence, value } from './grounding';
import { normalizeRequirement } from './normalizer';

const NO_INCUMBENT = { incumbent: null, _meta: { grounded: false, degraded: false } };

const vaReq = (extra: Record<string, unknown> = {}) =>
  normalizeRequirement({
    title: 'Janitorial services for the medical center',
    agency: 'VA',
    keyword: 'janitorial',
    description: 'Janitorial services for the medical center.',
    naics: '561720',
    ...extra,
  }).normalized;

const navyRow = (i: number) => ({
  awardId: `N0001${i}`, recipientName: `NAVY VENDOR ${i}`, awardAmount: 100_000 + i,
  startDate: '2023-01-01', endDate: '2025-01-01',
  agency: 'Department of Defense', subAgency: 'NAVAL SEA SYSTEMS COMMAND',
  naicsCode: '561720', usaSpendingUrl: `https://www.usaspending.gov/award/N${i}`,
});
const vaRow = (i: number) => ({
  ...navyRow(i), awardId: `36C1${i}`, agency: 'Department of Veterans Affairs', subAgency: 'Department of Veterans Affairs',
});

beforeEach(() => { calls.impl = null; });

describe('M4: agency matching is whole-word, with department acronyms', () => {
  it('"VA" never matches "NAVAL SEA SYSTEMS COMMAND" (red on substring matching)', () => {
    const c = checkAgencyConsistency({ agency: 'VA' }, { awardingAgency: 'Department of Defense', awardingSubAgency: 'NAVAL SEA SYSTEMS COMMAND' });
    expect(c.passed).toBe(false);
  });

  it('"VA" matches the spelled-out Department of Veterans Affairs', () => {
    const c = checkAgencyConsistency({ agency: 'VA' }, { awardingAgency: 'Department of Veterans Affairs' });
    expect(c.passed).toBe(true);
  });

  it('a parenthesised acronym and the full name still match', () => {
    expect(checkAgencyConsistency({ agency: 'Defense Health Agency' }, { awardingSubAgency: 'DEFENSE HEALTH AGENCY (DHA)' }).passed).toBe(true);
    expect(checkAgencyConsistency({ agency: 'DHA' }, { awardingSubAgency: 'DEFENSE HEALTH AGENCY (DHA)' }).passed).toBe(true);
  });

  it('containsWords needs whole words', () => {
    expect(containsWords('naval sea systems command', 'va')).toBe(false);
    expect(containsWords('department of veterans affairs', 'veterans affairs')).toBe(true);
    expect(containsWords('', 'va')).toBe(false);
  });
});

describe('M4: rows returned but none confirmed is unknown, never a measured zero', () => {
  it('Navy rows for a VA requirement → unknown, not "No matching award history found"', async () => {
    calls.impl = (t) => (t === 'search_past_contracts'
      ? { awards: [navyRow(1), navyRow(2), navyRow(3)], _meta: { grounded: true, degraded: false, count: 3 } }
      : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    expect(s.awards).toHaveLength(0);
    expect(s.awardsFinding.state).toBe('unknown');
    expect(JSON.stringify(s.awardsFinding)).toMatch(/returned 3 row\(s\).*none could be confirmed.*not a finding of no awards/);
    expect(JSON.stringify(s.awardsFinding)).not.toMatch(/No matching award history found/);
    const m = s.retrievalManifests.find((x) => x.tool === 'search_past_contracts');
    expect(m?.strict_scope_result ?? (m as unknown as { strictScopeResult?: string })?.strictScopeResult).not.toBe('empty');
  });

  it('an EMPTY grounded search is still a measured zero', async () => {
    calls.impl = (t) => (t === 'search_past_contracts' ? { awards: [], _meta: { grounded: true, degraded: false, count: 0 } } : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    expect(s.awardsFinding.state).toBe('true_zero');
  });

  it('VA rows for a VA requirement are counted', async () => {
    calls.impl = (t) => (t === 'search_past_contracts'
      ? { awards: [vaRow(1), navyRow(2)], _meta: { grounded: true, degraded: false, count: 2 } }
      : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    expect(s.awards).toHaveLength(1);
    expect(s.awardsFinding.state).toBe('value');
    expect(s.awardsRetrievalCap).toBeUndefined();
  });
});

describe('M5: a full page is never a total', () => {
  it('search path: a full page with no reported total → "at least N match", never a total', async () => {
    const rows = Array.from({ length: SECTION9_AWARD_LIMIT }, (_, i) => vaRow(i));
    calls.impl = (t) => (t === 'search_past_contracts' ? { awards: rows, _meta: { grounded: true, degraded: false } } : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    expect(s.awardsRetrievalCap).toBe(SECTION9_AWARD_LIMIT);
    expect(JSON.stringify(s.awardsFinding)).toMatch(new RegExp(`at least ${SECTION9_AWARD_LIMIT} awards match, and the total was not reported \\(the search returns at most ${SECTION9_AWARD_LIMIT}, so this is not a total\\)`));
    expect(s.awardsMatchingTotal).toBeUndefined();
  });

  it('MRR-02 search path: _meta.total is not a count (it is summed page sizes) → "at least N", never "about"', async () => {
    const rows = Array.from({ length: SECTION9_AWARD_LIMIT }, (_, i) => vaRow(i));
    calls.impl = (t) => (t === 'search_past_contracts' ? { awards: rows, _meta: { grounded: true, degraded: false, count: rows.length, total: 1234 } } : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    const text = JSON.stringify(s.awardsFinding);
    expect(text).toMatch(/at least 50 awards match, and the total was not reported/);
    expect(text).not.toMatch(/about|1,234/);
    expect(s.awardsMatchingTotal).toBeUndefined();
  });

  it('MRR-02 search path: a spending_by_award_count total is "of N matching", never "about"', async () => {
    const rows = Array.from({ length: SECTION9_AWARD_LIMIT }, (_, i) => vaRow(i));
    calls.impl = (t) => (t === 'search_past_contracts'
      ? { awards: rows, _meta: { grounded: true, degraded: false, count: rows.length, total: 1234, total_is_count: true } }
      : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    const text = JSON.stringify(s.awardsFinding);
    expect(text).toMatch(/of 1,234 matching awards/);
    expect(text).not.toMatch(/about/);
    expect(s.awardsMatchingTotal).toBe(1234);
    expect(s.awardsMatchingTotalEstimated).toBeUndefined();
  });

  it('MRR-02: a reported total smaller than the page is not trusted', async () => {
    const rows = Array.from({ length: SECTION9_AWARD_LIMIT }, (_, i) => vaRow(i));
    calls.impl = (t) => (t === 'search_past_contracts' ? { awards: rows, _meta: { grounded: true, degraded: false, total: 3 } } : NO_INCUMBENT);
    const s = await buildSection9(vaReq(), '561720');
    expect(s.awardsMatchingTotal).toBeUndefined();
    expect(JSON.stringify(s.awardsFinding)).toMatch(/at least 50 awards match/);
  });

  it('office path: a full page → "the N largest by award value, of M matching … not the office\'s total"', async () => {
    calls.impl = () => NO_INCUMBENT;
    const officeRow = (i: number) => ({
      piid: `36C25020P${String(i).padStart(4, '0')}`, recipientName: 'X', recipientUei: 'X', awardAmount: 1_000 + i, description: 'JANITORIAL',
      startDate: '2020-01-01', endDate: '2021-01-01', awardingAgency: 'Department of Veterans Affairs',
      awardingSubAgency: 'Department of Veterans Affairs', awardingOffice: '36C250', awardingOfficeCode: '36C250',
      naicsCode: '561720', pscCode: 'S201', popState: 'OH', popCity: 'X', awardType: 'PO', awardId: `CONT_AWD_${i}`, asOf: '2026-07-23',
    });
    const s = await buildSection9(vaReq({ agency: 'Department of Veterans Affairs', office: '36C250 250-NETWORK CONTRACT OFFICE 10 (36C250)' }), '561720', {
      officeAwardLookup: async () => ({
        ok: true, asOf: '2026-07-23', retrievedAt: '2026-11-30T00:00:00.000Z', query: {},
        rows: Array.from({ length: SECTION9_AWARD_LIMIT }, (_, i) => officeRow(i)),
        totalMatching: 640,
      }),
      competitionLookup: async () => null,
    } as Parameters<typeof buildSection9>[2]);
    expect(s.awardsRetrievalCap).toBe(SECTION9_AWARD_LIMIT);
    const text = JSON.stringify(s.awardsFinding);
    expect(text).toMatch(/largest award\(s\) by award value made by contracting office 36C250, of 640 matching awards/);
    expect(s.awardsMatchingTotal).toBe(640);
    expect(s.awardsMatchingTotalEstimated).toBeUndefined();
    expect(text).toMatch(/not the office's total/);
    expect(text).toMatch(/BUYER \/ CONTRACTING HISTORY/);
  });

  it('decision brief: a capped count says it is not a total; an uncapped one does not', () => {
    const ev = evidence('fixture', {});
    const base = {
      determination: value('undetermined' as const, ev), recommendation: value('x', ev),
      buyerHistoryEmpty: false, buyerHistoryUnknown: false, installationContextPresent: false,
      pricingUnknown: false, pricingDegraded: false, buyerOfficeQueried: true,
    };
    expect(buildDecisionBrief({ ...base, buyerAwardCount: 25, buyerAwardRetrievalCap: 25 }).found)
      .toMatch(/first 25 awards the lookup returned, so the count is not a total/);
    expect(buildDecisionBrief({ ...base, buyerAwardCount: 50, buyerAwardRetrievalCap: 50, buyerAwardMatchingTotal: 640 }).found)
      .toMatch(/first 50 awards the lookup returned, of 640 matching, so the count is not a total/);
    expect(buildDecisionBrief({ ...base, buyerAwardCount: 50, buyerAwardRetrievalCap: 50, buyerAwardMatchingTotal: 1234, buyerAwardMatchingTotalEstimated: true }).found)
      .not.toMatch(/about/);
    expect(buildDecisionBrief({ ...base, buyerAwardCount: 7 }).found).not.toMatch(/not a total/);
  });
});
