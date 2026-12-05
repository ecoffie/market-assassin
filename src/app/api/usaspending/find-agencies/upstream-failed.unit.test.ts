/**
 * find-agencies stops paging on a USAspending failure and carries on, so an outage
 * used to come back as `success: true, agencies: []` — the same shape as a market
 * with no awards. Target-market-research then said "No matching agencies" and the
 * Market Research headline showed a confident 0 during the outage.
 * `upstream_failed` tells the two apart.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/utils/fpds-api', () => ({
  fetchFPDSByNaics: vi.fn(async () => { throw new Error('fpds down'); }),
  mapFPDSToAgencies: vi.fn(() => []),
}));

import { POST } from './route';

const call = (body: Record<string, unknown>) =>
  POST(new NextRequest('https://getmindy.ai/api/usaspending/find-agencies', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));

const BODY = { naicsCode: '484230', businessType: '', veteranStatus: 'Not Applicable', zipCode: '' };

describe('find-agencies — empty is only confirmed when USAspending answered', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('every request erroring → upstream_failed: true', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } });
    }));
    const json = await (await call(BODY)).json();
    expect(json.agencies ?? []).toEqual([]);
    expect(json.success).toBe(true); // the outage still answers "success" — hence the flag
    expect(json.upstream_failed).toBe(true);
  });

  it('a 200 without a results array is not an answer → upstream_failed: true', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ results: null }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const json = await (await call(BODY)).json();
    expect(json.agencies ?? []).toEqual([]);
    expect(json.upstream_failed).toBe(true);
  });

  it('USAspending answering with no awards → a confirmed empty (upstream_failed: false)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const json = await (await call(BODY)).json();
    expect(json.agencies ?? []).toEqual([]);
    expect(json.upstream_failed).toBe(false);
  });
});
