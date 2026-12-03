import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { AwardCompetitionFields, CompetitionFacts } from '@/lib/opportunities/competition-facts';

const factsFor = vi.fn();
const parentFallback = vi.fn();
const getCached = vi.fn();
const checkRateLimit = vi.fn();
vi.mock('@/lib/opportunities/competition-facts', async (orig) => {
  const actual = await orig<typeof import('@/lib/opportunities/competition-facts')>();
  return { ...actual, competitionFactsFor: (...a: unknown[]) => factsFor(...a), applyParentVehicleFallback: (...a: unknown[]) => parentFallback(...a) };
});
vi.mock('@/lib/mcp/external-cache', () => ({ getCached: (...a: unknown[]) => getCached(...a) }));
vi.mock('@/lib/rate-limit', async (orig) => {
  const actual = await orig<typeof import('@/lib/rate-limit')>();
  return { ...actual, checkRateLimit: (...a: unknown[]) => checkRateLimit(...a) };
});

import { CONTRACT_ID_RE, GET, MISS_LIMIT_PER_HOUR, parentVehicleId } from './route';
import { COMPETITION_CACHE_API, competitionCacheKey } from '@/lib/opportunities/competition-facts';

const req = (q: string, ip = '203.0.113.7') =>
  new NextRequest(`http://localhost/api/app/recompete-competition?${q}`, { headers: { 'x-forwarded-for': ip } });

const facts: CompetitionFacts = {
  class: 'competed', label: 'Competed · 4 offers', detail: 'Competed; 4 offers received.',
  extent_competed: 'FULL AND OPEN COMPETITION', set_aside: null, offers_received: 4, sole_source_reason: null,
  abilityone_holder: null, set_aside_reported: 'NO SET ASIDE USED.', source: 'usaspending_award',
  offers_source: 'usaspending_award', set_aside_source: 'usaspending_award',
  award_record: { period_current_end: '2026-09-30', period_potential_end: '2029-09-30' } as CompetitionFacts['award_record'],
};
const allowed = { allowed: true, remaining: 59, limit: MISS_LIMIT_PER_HOUR, resetAt: Math.floor(Date.now() / 1000) + 3600 };

describe('GET /api/app/recompete-competition', () => {
  beforeEach(() => { factsFor.mockReset(); parentFallback.mockReset(); parentFallback.mockResolvedValue(undefined); getCached.mockReset(); checkRateLimit.mockReset(); getCached.mockResolvedValue(null); checkRateLimit.mockResolvedValue(allowed); });

  it('strict input: only a generated award id or a PIID; anything else is 400 with no lookup', async () => {
    for (const ok of ['CONT_AWD_N0017422F3004_9700_N0017419D0001_9700', 'CONT_IDV_FA850124D0002_9700', '36C25726P0687', 'W912DY-20-D-0001']) expect(CONTRACT_ID_RE.test(ok)).toBe(true);
    for (const q of ['', 'id=', 'id=%3Cscript%3E', 'id=ab', "id=x'%20OR%201=1", 'id=GS-35F-0119Y%20(%2B3%20more)', `id=${'A'.repeat(200)}`]) {
      const res = await GET(req(q));
      expect(res.status).toBe(400);
    }
    expect(factsFor).not.toHaveBeenCalled();
    expect(getCached).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it('cache first: a cached record answers with no USAspending call and no rate-limit charge', async () => {
    const fields: AwardCompetitionFields = { extent_competed: 'FULL AND OPEN COMPETITION', number_of_offers_received: '6', type_set_aside_description: 'HUBZONE SET-ASIDE' } as AwardCompetitionFields;
    getCached.mockResolvedValue(fields);
    const body = await (await GET(req('id=CONT_IDV_FA850124D0002_9700'))).json();
    expect(getCached).toHaveBeenCalledWith(COMPETITION_CACHE_API, competitionCacheKey('CONT_IDV_FA850124D0002_9700', { agency: null, recipient: null }));
    expect(factsFor).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(body).toMatchObject({ success: true, checked: true, from_cache: true });
    expect(body.competition.offers).toBe(6);
  });

  it('a cache miss is rate-limited per IP, then uses the shared lookup with the row hints', async () => {
    factsFor.mockResolvedValue(new Map([['CONT_AWD_X1', facts]]));
    const body = await (await GET(req('id=CONT_AWD_X1&agency=Department%20of%20the%20Navy&recipient=Acme'))).json();
    expect(checkRateLimit).toHaveBeenCalledWith('recompete-competition:ip:203.0.113.7', MISS_LIMIT_PER_HOUR, 3600);
    expect(factsFor).toHaveBeenCalledWith(['CONT_AWD_X1'], undefined, expect.objectContaining({ hints: new Map([['CONT_AWD_X1', { agency: 'Department of the Navy', recipient: 'Acme' }]]) }));
    expect(body).toMatchObject({
      success: true, checked: true, from_cache: false, source: 'usaspending_award',
      competition: { class: 'competed', offers: 4, current_end: '2026-09-30', potential_end: '2029-09-30' },
    });
  });

  it('over the limit: 429 with the standard headers, and USAspending is not called', async () => {
    checkRateLimit.mockResolvedValue({ ...allowed, allowed: false, remaining: 0 });
    const res = await GET(req('id=CONT_AWD_X2'));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect(factsFor).not.toHaveBeenCalled();
  });

  it('a record that could not be read is reported as not checked, never zero', async () => {
    factsFor.mockResolvedValue(new Map([['CONT_AWD_Y1', { ...facts, class: 'unknown', source: 'none', offers_received: null, set_aside_reported: null, award_record: null }]]));
    const body = await (await GET(req('id=CONT_AWD_Y1'))).json();
    expect(body.checked).toBe(false);
    expect(body.competition.offers).toBeNull();
  });
});

describe('task orders: the parent vehicle (shared applyParentVehicleFallback)', () => {
  beforeEach(() => { factsFor.mockReset(); parentFallback.mockReset(); getCached.mockReset(); checkRateLimit.mockReset(); getCached.mockResolvedValue(null); checkRateLimit.mockResolvedValue(allowed); });

  it('derives the parent IDV from an order id; definitive contracts, IDVs and raw PIIDs have none', () => {
    expect(parentVehicleId('CONT_AWD_140E0124F0009_1436_GS35F013BA_4732')).toBe('CONT_IDV_GS35F013BA_4732');
    expect(parentVehicleId('CONT_AWD_15PCMD25F00000007_1550_15PCMD24A00000003_1550')).toBe('CONT_IDV_15PCMD24A00000003_1550');
    expect(parentVehicleId('CONT_AWD_16PBGC23C0025_1665_-NONE-_-NONE-')).toBeNull();
    expect(parentVehicleId('CONT_IDV_FA850124D0002_9700')).toBeNull();
    expect(parentVehicleId('36C25726P0687')).toBeNull();
  });

  it('an order runs the shared fallback with its parent, and the borrowed offers come back labelled', async () => {
    const id = 'CONT_AWD_140E0124F0009_1436_GS35F013BA_4732';
    const own = { ...facts, offers_received: null, offers_source: null };
    factsFor.mockResolvedValue(new Map([[id, own]]));
    parentFallback.mockImplementation(async (m: Map<string, CompetitionFacts>) => { m.set(id, { ...own, offers_received: 9, offers_source: 'usaspending_parent_idv' }); });
    const body = await (await GET(req(`id=${id}`))).json();
    expect(parentFallback).toHaveBeenCalledWith(expect.any(Map), new Map([[id, 'CONT_IDV_GS35F013BA_4732']]), undefined, expect.any(Number));
    expect(body.competition).toMatchObject({ offers: 9, offers_source: 'usaspending_parent_idv' });
  });

  it('a definitive contract never runs the fallback', async () => {
    const id = 'CONT_AWD_16PBGC23C0025_1665_-NONE-_-NONE-';
    factsFor.mockResolvedValue(new Map([[id, facts]]));
    await GET(req(`id=${id}`));
    expect(parentFallback).not.toHaveBeenCalled();
  });

  it('cache first still holds when the cached order record is complete; an incomplete one reads the parent', async () => {
    const id = 'CONT_AWD_140E0124F0009_1436_GS35F013BA_4732';
    getCached.mockResolvedValue({ extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION', number_of_offers_received: '3' });
    const complete = await (await GET(req(`id=${id}`))).json();
    expect(complete.from_cache).toBe(true);
    expect(factsFor).not.toHaveBeenCalled();
    getCached.mockResolvedValue({ extent_competed: 'A', extent_competed_description: 'FULL AND OPEN COMPETITION' });   // offers missing on the order
    factsFor.mockResolvedValue(new Map([[id, { ...facts, offers_received: null }]]));
    const incomplete = await (await GET(req(`id=${id}`))).json();
    expect(incomplete.from_cache).toBe(false);
    expect(parentFallback).toHaveBeenCalled();
  });
});
