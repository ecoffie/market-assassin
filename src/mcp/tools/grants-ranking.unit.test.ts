/**
 * search_grants ranks by what the keyword names and includes forecasted programs (Ask Mindy Backend Spec,
 * Tools: "rank by grant title and assistance listing; include forecasted programs").
 * Grants.gov's search endpoint sorts only by date, so a newest grant whose synopsis merely mentions the
 * word came first. Fetch is mocked with production-shaped Grants.gov hits; no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rankGrantsByRelevance, type GrantResult } from '@/lib/grants/search';
import { grantsSearch } from './grants';

const hit = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, number: `NUM-${id}`, title, agencyCode: 'USDA-RUS', agency: 'Rural Utilities Service', openDate: '11/01/2026',
  closeDate: '01/15/2027', oppStatus: 'posted', docType: 'synopsis', cfdaList: ['10.886'], synopsis: 'Program synopsis', ...extra,
});
const g = (title: string, extra: Partial<GrantResult> = {}): GrantResult => ({
  oppNumber: title, title, agency: 'A', agencyCode: 'A', description: '', awardCeiling: null, postedDate: null, closeDate: null,
  status: 'posted', cfdaList: [], url: 'u', ...extra,
});

describe('rankGrantsByRelevance', () => {
  it('exact title → all terms in the title → some terms in the title → synopsis only; recency kept within a tier', () => {
    const ranked = rankGrantsByRelevance([
      g('Community Facilities Program'), // synopsis-only (newest)
      g('Rural Health Clinic Support'), // partial title ("rural")
      g('Rural Broadband Deployment'), // all terms, newer
      g('ReConnect Rural Broadband Loans'), // all terms, older
      g('Rural Broadband'), // exact title match, oldest
    ], 'rural broadband');
    expect(ranked.map((x) => [x.title, x.match])).toEqual([
      ['Rural Broadband', 'title'],
      ['Rural Broadband Deployment', 'title'],
      ['ReConnect Rural Broadband Loans', 'title'],
      ['Rural Health Clinic Support', 'title_partial'],
      ['Community Facilities Program', 'description'],
    ]);
  });

  it('short or stopword-only query still ranks exact title match first', () => {
    const ranked = rankGrantsByRelevance([
      g('General Research Award'),
      g('AI'),
    ], 'AI');
    expect(ranked.map((x) => [x.title, x.match])).toEqual([
      ['AI', 'title'],
      ['General Research Award', 'description'],
    ]);
  });

  it('matches complete title tokens rather than arbitrary prefixes, treating trailing periods as boundaries', () => {
    const ranked = rankGrantsByRelevance([
      g('Rural Broadbanding Workforce Training'),
      g('Expanding Rural Broadband.'),
    ], 'rural broadband');
    expect(ranked.map((x) => [x.title, x.match])).toEqual([
      ['Expanding Rural Broadband.', 'title'],
      ['Rural Broadbanding Workforce Training', 'title_partial'],
    ]);
  });

  it('an Assistance Listing number keyword matches the listing, not the text', () => {
    const ranked = rankGrantsByRelevance([g('Other program', { cfdaList: ['93.123'] }), g('Target program', { cfdaList: ['10.886'] })], '10.886');
    expect(ranked[0]).toMatchObject({ title: 'Target program', match: 'assistance_listing' });
  });

  it('no keyword → unchanged order, no match label', () => {
    const input = [g('B'), g('A')];
    expect(rankGrantsByRelevance(input, '')).toEqual(input);
  });
});

describe('search_grants tool', () => {
  const bodies: Array<Record<string, unknown>> = [];
  beforeEach(() => {
    bodies.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      bodies.push(body);
      const forecasted = body.oppStatuses === 'forecasted';
      const oppHits = forecasted
        ? [hit('f1', 'Rural Broadband Technical Assistance', { oppStatus: 'forecasted' })]
        : [hit('p1', 'Community Facilities Direct Loans', { synopsis: 'includes rural broadband' }), hit('p2', 'Rural Broadband Deployment')];
      return new Response(JSON.stringify({ oppHits, hitCount: oppHits.length }), { status: 200 });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('no status → searches posted AND forecasted (each with date sort), ranked together, forecasted labelled and counted', async () => {
    const r = await grantsSearch({ keyword: 'rural broadband' });
    expect(bodies.map((b) => b.oppStatuses).sort()).toEqual(['forecasted', 'posted']);
    expect(bodies.every((b) => b.sortBy === 'openDate|desc')).toBe(true);
    expect(r._meta.statuses_searched).toEqual(['posted', 'forecasted']);
    expect(r.grants.map((x) => [x.title, x.match, x.status])).toEqual([
      ['Rural Broadband Deployment', 'title', 'posted'],
      ['Rural Broadband Technical Assistance', 'title', 'forecasted'],
      ['Community Facilities Direct Loans', 'description', 'posted'],
    ]);
    expect(r._meta.forecasted_count).toBe(1);
    expect(r._meta.total).toBe(3);
    expect(r._meta.degraded).toBe(false);
  });

  it('forecasted hit with omitted oppStatus still carries status="forecasted" and is counted', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (body.oppStatuses === 'forecasted') {
        return new Response(JSON.stringify({
          oppHits: [hit('f1', 'Rural Broadband', { oppStatus: undefined })],
          hitCount: 1,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        oppHits: [hit('p1', 'Rural Broadband Deployment')],
        hitCount: 1,
      }), { status: 200 });
    }));
    const r = await grantsSearch({ keyword: 'rural broadband' });
    expect(r.grants[0]).toMatchObject({ title: 'Rural Broadband', status: 'forecasted', match: 'title' });
    expect(r._meta.forecasted_count).toBe(1);
    expect(r._meta.total).toBe(2);
  });

  it('no keyword and no status → merges posted and forecasted newest-first so forecasted rows are included', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (body.oppStatuses === 'forecasted') {
        return new Response(JSON.stringify({
          oppHits: [hit('f1', 'Upcoming Grant', { oppStatus: 'forecasted', openDate: '10/20/2025' })],
          hitCount: 1,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        oppHits: [
          hit('p1', 'Newer Posted Grant', { openDate: '10/25/2025' }),
          hit('p2', 'Older Posted Grant', { openDate: '10/10/2025' }),
        ],
        hitCount: 2,
      }), { status: 200 });
    }));
    const r = await grantsSearch({ limit: 2 });
    expect(r.grants.map((x) => [x.title, x.status])).toEqual([
      ['Newer Posted Grant', 'posted'],
      ['Upcoming Grant', 'forecasted'],
    ]);
    expect(r._meta.forecasted_count).toBe(1);
  });

  it('a keyword search fetches a wider window than the page, so title matches can be ranked first', async () => {
    await grantsSearch({ keyword: 'rural broadband', status: 'posted', limit: 5 });
    expect(bodies).toHaveLength(1);
    expect(Number(bodies[0].rows)).toBeGreaterThanOrEqual(50);
    expect(bodies[0].sortBy).toBe('openDate|desc'); // still a date sort Grants.gov accepts
  });

  it('an explicit status is one call; forecasted_count is null when forecasted was not searched', async () => {
    const rForecast = await grantsSearch({ keyword: 'rural broadband', status: 'forecasted' });
    expect(bodies.map((b) => b.oppStatuses)).toEqual(['forecasted']);
    expect(rForecast._meta.statuses_searched).toEqual(['forecasted']);
    expect(rForecast._meta.forecasted_count).toBe(1);

    bodies.length = 0;
    const rPosted = await grantsSearch({ keyword: 'rural broadband', status: 'posted' });
    expect(bodies.map((b) => b.oppStatuses)).toEqual(['posted']);
    expect(rPosted._meta.forecasted_count).toBeNull();
  });

  it('unknown is never 0: failed forecasted call returns degraded=true, total=null, forecasted_count=null', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (body.oppStatuses === 'forecasted') {
        return new Response('upstream error', { status: 503 });
      }
      return new Response(JSON.stringify({
        oppHits: [hit('p1', 'Rural Broadband Deployment')],
        hitCount: 1,
      }), { status: 200 });
    }));
    const r = await grantsSearch({ keyword: 'rural broadband' });
    expect(r._meta.degraded).toBe(true);
    expect(r._meta.grounded).toBe(true);
    expect(r._meta.total).toBeNull();
    expect(r._meta.forecasted_count).toBeNull();
    expect(r._meta.failed_statuses).toEqual(['forecasted']);
    expect(r._meta.incomplete_reason).toContain('forecasted');
    expect(r.grants).toHaveLength(1);
  });

  it('unknown is never 0: when both calls fail, total and forecasted_count are null (never 0)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 500 })));
    const r = await grantsSearch({ keyword: 'rural broadband' });
    expect(r._meta.degraded).toBe(true);
    expect(r._meta.grounded).toBe(false);
    expect(r._meta.total).toBeNull();
    expect(r._meta.forecasted_count).toBeNull();
    expect(r._meta.failed_statuses).toEqual(['posted', 'forecasted']);
  });

  it('unknown is never 0: missing hitCount or truncated agency filter reports total=null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      oppHits: [hit('p1', 'Rural Broadband', { agencyCode: 'USDA-RUS' })],
    }), { status: 200 })));
    const rNoHitCount = await grantsSearch({ keyword: 'rural broadband', status: 'posted' });
    expect(rNoHitCount._meta.total).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      oppHits: [hit('p1', 'Rural Broadband', { agencyCode: 'USDA-RUS' })],
      hitCount: 500,
    }), { status: 200 })));
    const rTruncAgency = await grantsSearch({ keyword: 'rural broadband', agency: 'USDA', status: 'posted' });
    expect(rTruncAgency._meta.total).toBeNull();
  });

  it('breaks equal-relevance ties by postedDate across posted and forecasted', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      if (body.oppStatuses === 'forecasted') {
        return new Response(JSON.stringify({
          oppHits: [hit('f1', 'Rural Broadband Technical Assistance', { oppStatus: 'forecasted', openDate: '10/25/2025' })],
          hitCount: 1,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        oppHits: [hit('p1', 'Rural Broadband Deployment', { openDate: '10/01/2025' })],
        hitCount: 1,
      }), { status: 200 });
    }));
    const r = await grantsSearch({ keyword: 'rural broadband', limit: 1 });
    expect(r.grants.map((x) => [x.title, x.status])).toEqual([
      ['Rural Broadband Technical Assistance', 'forecasted'],
    ]);
  });

  it('truncated multi-status pages report total=null and expose per-status totals (never assuming disjointness)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      const isForecast = body.oppStatuses === 'forecasted';
      return new Response(JSON.stringify({
        oppHits: [hit(isForecast ? 'f1' : 'p1', 'Rural Broadband Deployment', { oppStatus: isForecast ? 'forecasted' : 'posted' })],
        hitCount: isForecast ? 40 : 60,
      }), { status: 200 });
    }));
    const r = await grantsSearch({ keyword: 'rural broadband', limit: 10 });
    expect(r.grants).toHaveLength(2);
    expect(r._meta.total).toBeNull();
    expect(r._meta.status_totals).toEqual({ posted: 60, forecasted: 40 });
  });
});
