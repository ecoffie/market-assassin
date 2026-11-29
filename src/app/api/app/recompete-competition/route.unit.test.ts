import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { AwardCompetitionFields, CompetitionFacts } from '@/lib/opportunities/competition-facts';

const factsFor = vi.fn();
const getCached = vi.fn();
const checkRateLimit = vi.fn();
vi.mock('@/lib/opportunities/competition-facts', async (orig) => {
  const actual = await orig<typeof import('@/lib/opportunities/competition-facts')>();
  return { ...actual, competitionFactsFor: (...a: unknown[]) => factsFor(...a) };
});
vi.mock('@/lib/mcp/external-cache', () => ({ getCached: (...a: unknown[]) => getCached(...a) }));
vi.mock('@/lib/rate-limit', async (orig) => {
  const actual = await orig<typeof import('@/lib/rate-limit')>();
  return { ...actual, checkRateLimit: (...a: unknown[]) => checkRateLimit(...a) };
});

import { CONTRACT_ID_RE, GET, MISS_LIMIT_PER_HOUR } from './route';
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
  beforeEach(() => { factsFor.mockReset(); getCached.mockReset(); checkRateLimit.mockReset(); getCached.mockResolvedValue(null); checkRateLimit.mockResolvedValue(allowed); });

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

describe('task orders: the parent vehicle fills what the order record left out (same rule as get_expiring_contracts)', () => {
  const ORDER = 'CONT_AWD_FA850126F0034_9700_FA850124D0005_9700';
  const PARENT = 'CONT_IDV_FA850124D0005_9700';
  const orderOwn: CompetitionFacts = {
    class: 'competed', label: 'Competed', detail: 'Competed.', extent_competed: 'FULL AND OPEN COMPETITION', set_aside: null,
    offers_received: null, sole_source_reason: null, abilityone_holder: null, set_aside_reported: null, source: 'usaspending_award',
    offers_source: null, set_aside_source: null,
    award_record: { period_current_end: '2026-04-30', period_potential_end: '2026-04-30' } as CompetitionFacts['award_record'],
  };
  const vehicle: CompetitionFacts = { ...facts, offers_received: 6, set_aside_reported: 'HUBZONE SET-ASIDE', offers_source: 'usaspending_award' };
  const vehicleFields = { extent_competed: 'FULL AND OPEN COMPETITION', number_of_offers_received: '6', type_set_aside_description: 'HUBZONE SET-ASIDE' } as AwardCompetitionFields;

  beforeEach(() => { factsFor.mockReset(); getCached.mockReset(); checkRateLimit.mockReset(); getCached.mockResolvedValue(null); checkRateLimit.mockResolvedValue(allowed); });

  it('order with no offer count: reads the parent IDV derived from the order id, labels the offers as the vehicle\'s, one rate-limit charge', async () => {
    factsFor.mockImplementation(async (ids: string[]) => new Map([[ids[0], ids[0] === ORDER ? orderOwn : vehicle]]));
    const body = await (await GET(req(`id=${ORDER}`))).json();
    expect(factsFor.mock.calls.map((c) => c[0])).toEqual([[ORDER], [PARENT]]);
    expect(body.competition).toMatchObject({ offers: 6, offers_source: 'usaspending_parent_idv', set_aside: expect.any(String), set_aside_source: 'usaspending_parent_idv' });
    // The order's OWN period dates are kept (never the vehicle's).
    expect(body.competition.current_end).toBe('2026-04-30');
    expect(body.parent_vehicle_id).toBe(PARENT);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
  });

  it('both records cached: answered with no USAspending call and no rate-limit charge', async () => {
    const ownFields = { extent_competed: 'FULL AND OPEN COMPETITION', number_of_offers_received: null } as unknown as AwardCompetitionFields;
    getCached.mockImplementation(async (_api: string, key: Record<string, unknown>) => (key.contract_id === ORDER ? ownFields : key.contract_id === PARENT ? vehicleFields : null));
    const body = await (await GET(req(`id=${ORDER}`))).json();
    expect(factsFor).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(body).toMatchObject({ from_cache: true, parent_vehicle_id: PARENT });
    expect(body.competition).toMatchObject({ offers: 6, offers_source: 'usaspending_parent_idv' });
  });

  it('over the limit at the parent step: the order\'s own facts are returned (offers stay unreported), never a 429 or a zero', async () => {
    const ownFields = { extent_competed: 'FULL AND OPEN COMPETITION', number_of_offers_received: null } as unknown as AwardCompetitionFields;
    getCached.mockImplementation(async (_api: string, key: Record<string, unknown>) => (key.contract_id === ORDER ? ownFields : null));
    checkRateLimit.mockResolvedValue({ ...allowed, allowed: false, remaining: 0 });
    const res = await GET(req(`id=${ORDER}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(factsFor).not.toHaveBeenCalled();
    expect(body.competition.offers).toBeNull();
    expect(body.competition.offers_source).toBeNull();
    expect(body.parent_vehicle_id).toBeUndefined();
  });

  it('no parent read for a standalone contract, or when the order record already has competition and offers', async () => {
    factsFor.mockResolvedValue(new Map([['CONT_AWD_W912DY20C0001_9700_-NONE-_-NONE-', { ...orderOwn }]]));
    await GET(req('id=CONT_AWD_W912DY20C0001_9700_-NONE-_-NONE-'));
    expect(factsFor).toHaveBeenCalledTimes(1);
    factsFor.mockReset();
    factsFor.mockResolvedValue(new Map([[ORDER, { ...orderOwn, offers_received: 3, offers_source: 'usaspending_award' }]]));
    const body = await (await GET(req(`id=${ORDER}`))).json();
    expect(factsFor).toHaveBeenCalledTimes(1);
    expect(body.competition).toMatchObject({ offers: 3, offers_source: 'usaspending_award' });
    expect(body.parent_vehicle_id).toBeUndefined();
  });
});
