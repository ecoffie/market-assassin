import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import cases from '@/lib/sam/__fixtures__/notice-text/regression-cases.json';
import { readNoticeText } from '@/lib/sam/notice-text-status';
import { fitRankingNote, rankFindResult } from './compose';

// Reviewer B on #3607 (c060ff46): live Ask Mindy ranked a BPA-restricted Open now notice as Top Pick #1.
const NOW = Date.parse('2026-12-20T12:00:00Z');
const profile = {
  companyName: 'Cascade Reforestation Test LLC', naicsCodes: ['115310'], states: ['OR'], certifications: [],
  keywords: ['tree planting', 'reforestation'], unknown: [],
};
const bpa = cases.find((c) => c.case === '1240BG27Q0004')!;
const text = readNoticeText(bpa.description, bpa.solicitation_number);

// Shaped as find_opportunities builds it: a restricted notice carries not_biddable (find-opportunities.ts).
const RESTRICTED = {
  horizon: 'open_now', title: 'Tiller Ranger District Hand-Planting (LMIR BPA call order)', buyer: 'AGRICULTURE, DEPARTMENT OF',
  naics_code: '115310', place_of_performance_state: 'OR', set_aside_description: 'No Set aside used',
  response_deadline: '2026-12-21T20:00:00+00:00', notice_id: bpa.notice_id, solicitation_number: bpa.solicitation_number,
  not_biddable: true, notice_text: { restricted: true, findings: text.findings, note: 'limited to BPA holders' },
};
const OPEN_ITEM = {
  horizon: 'open_now', title: 'Reforestation hand-planting, Siuslaw National Forest', buyer: 'AGRICULTURE, DEPARTMENT OF',
  naics_code: '115310', place_of_performance_state: 'OR', set_aside_description: 'No Set aside used',
  response_deadline: '2027-01-15T20:00:00+00:00',
};
const find = (items: Array<Record<string, unknown>>) => ({
  horizons: {
    open_now: { status: 'grounded', matched_count: items.length, items },
    coming_back: { status: 'grounded', matched_count: 0, items: [] },
    coming_soon: { status: 'grounded', matched_count: 0, items: [] },
  },
});
type Find = Parameters<typeof rankFindResult>[0];

describe('rankFindResult: a notice the customer cannot bid is never a top pick', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('the fixture really is restricted by its own words', () => {
    expect(text.restricted).toBe(true);
  });

  it('1240BG27Q0004 (NAICS 115310, OR) is not Top Pick #1, even though it fits the company best', () => {
    const ctx = rankFindResult(find([RESTRICTED, OPEN_ITEM]) as Find, profile, { nowMs: NOW });
    expect(ctx.top_picks.map((p) => p.title)).toEqual([OPEN_ITEM.title]);
    expect(ctx.not_biddable_count).toBe(1);
    const note = fitRankingNote(ctx)!;
    expect(note).toContain(OPEN_ITEM.title);
    expect(note).not.toMatch(/^\d+\. Tiller Ranger District/m);
    expect(note).toMatch(/1 result\(s\) are not biddable for this customer/);
    expect(note).toMatch(/not top picks and not prime first moves/);
  });

  it('when only the restricted notice matches, there is no top pick and the note says why', () => {
    const ctx = rankFindResult(find([RESTRICTED]) as Find, profile, { nowMs: NOW });
    expect(ctx.top_picks).toEqual([]);
    const note = fitRankingNote(ctx)!;
    expect(note).toContain('No result cleared the fit threshold');
    expect(note).toMatch(/not biddable for this customer/);
    expect(note).not.toMatch(/^\d+\. /m);
  });

  it('without a restricted notice the result is unchanged (no extra field, no extra line)', () => {
    const ctx = rankFindResult(find([OPEN_ITEM]) as Find, profile, { nowMs: NOW });
    expect(ctx).not.toHaveProperty('not_biddable_count');
    expect(fitRankingNote(ctx)).not.toMatch(/not biddable/);
  });

  // Codex round 6 on #3607: an unreadable notice is unconfirmed, never asserted as holder-only.
  it('an unreadable notice is out of the picks and named unconfirmed, not restricted', () => {
    const unreadable = { ...OPEN_ITEM, title: 'Unreadable planting notice', not_biddable: true, status: 'unknown', notice_text_unavailable: true };
    const ctx = rankFindResult(find([unreadable, OPEN_ITEM]) as Find, profile, { nowMs: NOW });
    expect(ctx.top_picks.map((p) => p.title)).toEqual([OPEN_ITEM.title]);
    expect(ctx).not.toHaveProperty('not_biddable_count');
    expect(ctx.unconfirmed_count).toBe(1);
    const note = fitRankingNote(ctx)!;
    expect(note).toMatch(/1 result\(s\) are open by their dates but their notice text could not be read/);
    expect(note).not.toMatch(/vehicle holders or one source/);
  });

  it('restricted and unreadable notices are counted and worded separately', () => {
    const unreadable = { ...OPEN_ITEM, title: 'Unreadable planting notice', not_biddable: true, status: 'unknown', notice_text_unavailable: true };
    const ctx = rankFindResult(find([RESTRICTED, unreadable, { ...unreadable, title: 'Another unreadable notice' }]) as Find, profile, { nowMs: NOW });
    expect(ctx.not_biddable_count).toBe(1);
    expect(ctx.unconfirmed_count).toBe(2);
    const note = fitRankingNote(ctx)!;
    expect(note).toMatch(/1 result\(s\) are not biddable for this customer: the notice's own words limit them/);
    expect(note).toMatch(/2 result\(s\) are open by their dates but their notice text could not be read/);
  });

  it('only unreadable notices: no top pick, and the note never claims a restriction', () => {
    const unreadable = { ...OPEN_ITEM, not_biddable: true, status: 'unknown', notice_text_unavailable: true };
    const note = fitRankingNote(rankFindResult(find([unreadable]) as Find, profile, { nowMs: NOW }))!;
    expect(note).toContain('No result cleared the fit threshold');
    expect(note).toMatch(/could not be read/);
    expect(note).not.toMatch(/vehicle holders or one source\. They are not top picks and not prime first moves/);
    expect(note).not.toMatch(/not biddable for this customer/);
  });
});
