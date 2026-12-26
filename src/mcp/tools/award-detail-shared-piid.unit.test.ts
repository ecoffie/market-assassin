/**
 * #3465 Spec v2, every surface: get_award_detail, /api/app/award-detail, search_past_contracts include_status and the
 * recompete detail enrichment never present one of several awards that share a contract number. Fixtures only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: true } }));
const searchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/usaspending/awards-search', async (orig) => ({
  ...(await orig<typeof import('@/lib/usaspending/awards-search')>()),
  searchAwardsByLocation: searchMock,
}));
vi.mock('@/lib/usaspending/freshness', async (orig) => ({
  ...(await orig<typeof import('@/lib/usaspending/freshness')>()),
  fetchUsaSpendingLastUpdated: vi.fn(async () => '2026-12-14'),
}));
const announcedSource = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/dod-contracts/lookup', async (orig) => ({
  ...(await orig<typeof import('@/lib/dod-contracts/lookup')>()),
  defaultDodAwardsSource: () => ({
    byContractNumbers: async () => { announcedSource.calls++; return []; },
    search: async () => [],
  }),
}));

import { NextRequest } from 'next/server';
import { getAwardDetail } from './award-detail';
import { searchPastContracts } from './past-contracts';
import { GET } from '@/app/api/app/award-detail/route';
import { classifyBillingOutcome, isBillable } from '@/lib/mcp/credit-integrity';
import { resolveRecompeteDetail, DetailFetchError, DetailUnresolvedError } from '@/lib/recompete/detail-enrich';
import { resolvePiidToIdChecked } from '@/lib/usaspending/award-detail';
import {
  GM_ID, ILLUMINA_ID, SHARED_A, SHARED_B, UNIQUE, fakeUsaspending, rowsFor,
} from '@/lib/usaspending/__fixtures__/shared-piid/fake-usaspending';

const now = new Date('2026-12-14T12:00:00Z');
const countingSource = () => {
  const s = { calls: 0, byContractNumbers: async () => { s.calls++; return []; }, search: async () => [] };
  return s;
};

describe('get_award_detail on a shared contract number', () => {
  it('returns no award, lists every candidate, asks, and is not charged', async () => {
    const src = countingSource();
    const r = await getAwardDetail({ piid: SHARED_A }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: src });
    expect(r.award).toBeNull();
    expect(r.candidates).toHaveLength(19);
    expect(r.candidates_total).toBe(19);
    expect(r.candidates!.map((c) => c.recipient)).toContain('ILLUMINA, INC.');
    expect(r.disambiguation).toMatch(/names 19 different awards.*Do not present any one of them/);
    expect(r._meta).toMatchObject({ grounded: false, degraded: false, resolution: 'ambiguous', piid_matches: 19, result_state: 'partial', resolved_id: null });
    expect(r._ai_hint?.summary).toMatch(/names 19 different awards/);
    // The announced-award fallback never runs on an ambiguous number.
    expect(src.calls).toBe(0);
    expect(r._meta.announced_award_check).toBeUndefined();
    // Not billed: the caller still has to choose.
    expect(classifyBillingOutcome(r)).toBe('nonbillable_invalid_input');
    expect(isBillable(classifyBillingOutcome(r))).toBe(false);
  });

  it('with the parent vehicle it returns that award (Illumina) and bills as a normal answer', async () => {
    const { fetcher, detailCalls } = fakeUsaspending();
    const r = await getAwardDetail({ piid: SHARED_A, parent_piid: '75N92020D00022' }, { now, fetcher, announcedSource: countingSource() });
    expect(r.award?.recipientName).toBe('ILLUMINA, INC.');
    expect(r._meta).toMatchObject({ grounded: true, resolution: 'found', resolved_id: ILLUMINA_ID, piid_matches: 19 });
    expect(r.queried).toEqual({ piid: SHARED_A, parent_piid: '75N92020D00022' });
    expect(r.candidates).toBeUndefined();
    expect(detailCalls).toEqual([ILLUMINA_ID]);
    expect(classifyBillingOutcome(r)).toBe('billable_success');
  });

  it('the fresh-v4 record (General & Mechanical Services) resolves with its parent', async () => {
    const r = await getAwardDetail({ piid: SHARED_B, parent_piid: '75N99022A00018' }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: countingSource() });
    expect(r.award?.recipientName).toMatch(/GENERAL AND MECHANICAL SERVICES/);
    expect(r._meta.resolved_id).toBe(GM_ID);
  });

  it('a capped search: no award, not charged, no announced fallback', async () => {
    const src = countingSource();
    const r = await getAwardDetail({ piid: SHARED_A, recipient: 'Illumina' }, { now, fetcher: fakeUsaspending({ alwaysHasNext: true }).fetcher, announcedSource: src });
    expect(r.award).toBeNull();
    expect(r._meta.resolution).toBe('capped');
    expect(r._meta.incomplete_reason).toBe('piid_search_capped');
    expect(isBillable(classifyBillingOutcome(r))).toBe(false);
    expect(src.calls).toBe(0);
  });

  it('a confirmed miss still runs the announced-award fallback; an outage does not', async () => {
    const miss = countingSource();
    const r = await getAwardDetail({ piid: 'ZZ0000ZZ0000' }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: miss });
    expect(r._meta.resolution).toBe('not_found');
    expect(miss.calls).toBe(1);
    const down = countingSource();
    const d = await getAwardDetail({ piid: UNIQUE }, { now, fetcher: fakeUsaspending({ failGroup: 'idvs' }).fetcher, announcedSource: down });
    expect(d._meta).toMatchObject({ degraded: true, resolution: 'unavailable', announced_award_check: 'not_checked' });
    expect(down.calls).toBe(0);
  });

  it('a unique contract number behaves as before', async () => {
    const r = await getAwardDetail({ piid: UNIQUE }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: countingSource() });
    expect(r._meta).toMatchObject({ grounded: true, resolution: 'found', piid_matches: 1 });
    expect(r.candidates).toBeUndefined();
  });
});

describe('/api/app/award-detail matches the MCP tool', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const get = (qs: string) => GET(new NextRequest(`https://getmindy.ai/api/app/award-detail?${qs}`));

  it('a shared number answers 409 with the same candidates, and no announced fallback', async () => {
    globalThis.fetch = fakeUsaspending().fetcher;
    const before = announcedSource.calls;
    const res = await get(`piid=${SHARED_A}&announced=1`);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, ambiguous: true, capped: false, piid_matches: 19, candidates_total: 19 });
    const tool = await getAwardDetail({ piid: SHARED_A }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: countingSource() });
    expect(body.candidates.map((c: { generatedId: string }) => c.generatedId).sort())
      .toEqual(tool.candidates!.map((c) => c.generatedId).sort());
    expect(announcedSource.calls).toBe(before);
  });

  it('returns every candidate, not a first page of 50, so the app chooser can reach each one (Codex on #3471)', async () => {
    const extra = Array.from({ length: 45 }, (_, i) => ({
      ...rowsFor(SHARED_A)[0],
      generated_internal_id: `CONT_AWD_${SHARED_A}_7529_EXTRA${String(i).padStart(3, '0')}_7529`,
    }));
    globalThis.fetch = fakeUsaspending({ noise: extra }).fetcher;
    const res = await get(`piid=${SHARED_A}`);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.candidates_total).toBe(64);
    expect(body.candidates).toHaveLength(64);
    expect(body.candidates.map((c: { generatedId: string }) => c.generatedId)).toContain(extra[44].generated_internal_id);
  });

  it('narrowing params resolve the same award as the tool', async () => {
    globalThis.fetch = fakeUsaspending().fetcher;
    const res = await get(`piid=${SHARED_B}&parent_piid=75N99022A00018`);
    expect(res.status).toBe(200);
    expect((await res.json()).detail.generatedId).toBe(GM_ID);
  });

  it('filters that remove every award of a number USAspending has answer 409 with the match count, and no announced fallback (Reviewer A on #3471)', async () => {
    globalThis.fetch = fakeUsaspending().fetcher;
    const before = announcedSource.calls;
    const res = await get(`piid=${SHARED_B}&recipient=NO%20SUCH%20VENDOR&announced=1`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, narrowing_excluded_all: true, piid_matches: 28 });
    expect(announcedSource.calls).toBe(before);
  });

  it('an upstream 5xx on the award detail is 503 (retry), not 404 plus the announced fallback (Reviewer B P3 on #3471)', async () => {
    const base = fakeUsaspending().fetcher;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
      /\/api\/v2\/awards\//.test(String(url)) ? new Response('{}', { status: 502 }) : base(url, init)) as typeof fetch;
    const before = announcedSource.calls;
    const res = await get(`id=${encodeURIComponent(ILLUMINA_ID)}&piid=${SHARED_A}&announced=1`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ success: false, unavailable: true });
    expect(announcedSource.calls).toBe(before);
  });

  it('an outage is 503, not "could not resolve"', async () => {
    globalThis.fetch = fakeUsaspending({ failGroup: 'contracts' }).fetcher;
    const res = await get(`piid=${UNIQUE}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ success: false, unavailable: true });
  });
});

describe('search_past_contracts include_status passes the row\'s own award id', () => {
  beforeEach(() => searchMock.mockReset());
  it('a shared task-order number still gets its status (the row\'s generated id, not the PIID)', async () => {
    const r0 = rowsFor(SHARED_A).find((x) => x.generated_internal_id === ILLUMINA_ID)!;
    searchMock.mockResolvedValue({
      awards: [{ awardId: SHARED_A, generatedId: ILLUMINA_ID, recipientName: r0['Recipient Name'], recipientUei: r0['Recipient UEI'], awardAmount: 1, description: '', startDate: r0['Start Date'], endDate: '2031-01-01', agency: 'HHS', subAgency: 'NIH', awardingOffice: '', naicsCode: '', naicsDescription: '', pscCode: '', pscDescription: '', recipientState: '', popState: '', awardType: 'C' }],
      total: 1, degraded: false, requestsFired: 1, stateScope: 'pop', textFilters: {},
    });
    const realFetch = globalThis.fetch;
    globalThis.fetch = fakeUsaspending().fetcher;
    try {
      const r = await searchPastContracts({ keyword: 'x', include_status: true });
      expect(r.status_checks?.[0]).toMatchObject({ award_id: SHARED_A, status: 'active' });
      // Same award the MCP tool returns for that id.
      const tool = await getAwardDetail({ id: ILLUMINA_ID }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: countingSource() });
      expect(tool.award?.recipientName).toBe('ILLUMINA, INC.');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('recompete detail enrichment never stamps or mis-fills a shared number', () => {
  const resolve = (opts: Parameters<typeof fakeUsaspending>[0] = {}) =>
    ((p: string, _f?: typeof fetch, n?: Parameters<typeof resolvePiidToIdChecked>[2]) => resolvePiidToIdChecked(p, fakeUsaspending(opts).fetcher, n)) as typeof resolvePiidToIdChecked;

  it('ambiguous without the incumbent → throws (row stays NULL), never EMPTY', async () => {
    const fetchDetail = vi.fn();
    await expect(resolveRecompeteDetail(SHARED_A, { resolvePiid: resolve(), fetchDetail, maxRetries: 0 })).rejects.toBeInstanceOf(DetailFetchError);
    expect(fetchDetail).not.toHaveBeenCalled();
  });

  it('capped → throws too', async () => {
    await expect(resolveRecompeteDetail(SHARED_A, { resolvePiid: resolve({ alwaysHasNext: true }), fetchDetail: vi.fn(), maxRetries: 0, narrowing: { recipient: 'Illumina' } }))
      .rejects.toBeInstanceOf(DetailFetchError);
  });

  it('the row\'s incumbent UEI picks the right award', async () => {
    const uei = rowsFor(SHARED_A).find((x) => x.generated_internal_id === ILLUMINA_ID)!['Recipient UEI'];
    const fetchDetail = vi.fn(async (id: string) => ({ state: 'found' as const, value: { pscCode: 'X', pscDescription: 'Y', description: id } as never }));
    const f = await resolveRecompeteDetail(SHARED_A, { resolvePiid: resolve(), fetchDetail, maxRetries: 0, narrowing: { recipientUei: uei } });
    expect(fetchDetail).toHaveBeenCalledWith(ILLUMINA_ID);
    expect(f.description).toBe(ILLUMINA_ID);
  });

  it('a UNIQUE contract number enriches as before even when the row\'s incumbent name or UEI does not line up (Reviewer A on #3471)', async () => {
    const fetchDetail = vi.fn(async (id: string) => ({ state: 'found' as const, value: { pscCode: 'X', pscDescription: 'Y', description: id } as never }));
    const f = await resolveRecompeteDetail(UNIQUE, {
      resolvePiid: resolve(), fetchDetail, maxRetries: 0,
      narrowing: { recipientUei: 'ZZZZZZZZZZZZ', recipient: 'A COMPLETELY DIFFERENT NAME' },
    });
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(f.psc_code).toBe('X');
  });

  it('a shared number the incumbent cannot pick is UNRESOLVED (stays NULL, not a failure), never EMPTY', async () => {
    const fetchDetail = vi.fn();
    await expect(resolveRecompeteDetail(SHARED_A, { resolvePiid: resolve(), fetchDetail, maxRetries: 0, narrowing: { recipient: 'NO SUCH VENDOR' } }))
      .rejects.toBeInstanceOf(DetailUnresolvedError);
    await expect(resolveRecompeteDetail(SHARED_A, { resolvePiid: resolve(), fetchDetail, maxRetries: 0 }))
      .rejects.toBeInstanceOf(DetailUnresolvedError);
    expect(fetchDetail).not.toHaveBeenCalled();
  });

  it('a confirmed miss is still stamped empty', async () => {
    const f = await resolveRecompeteDetail('ZZ0000ZZ0000', { resolvePiid: resolve(), fetchDetail: vi.fn(), maxRetries: 0 });
    expect(f).toEqual({ psc_code: null, psc_description: null, description: null });
  });
});

describe('_ai_hint on a narrowing that excludes every award (P3 from both #3471 reviewers)', () => {
  it('repeats the disambiguation instead of claiming no award matched', async () => {
    const r = await getAwardDetail({ piid: SHARED_B, parent_piid: 'NOPE00000' }, { now, fetcher: fakeUsaspending().fetcher, announcedSource: countingSource() });
    expect(r._meta.incomplete_reason).toBe('narrowing_excluded_all');
    expect(r._ai_hint?.summary).toBe(r.disambiguation);
    expect(r._ai_hint?.summary).not.toMatch(/No USASpending award matched/);
    expect(r._ai_hint?.how_to_use).toMatch(/Never say the award does not exist/);
    expect(r._ai_hint?.key_caveats.join(' ')).toMatch(/not a confirmed miss/);
  });
});
