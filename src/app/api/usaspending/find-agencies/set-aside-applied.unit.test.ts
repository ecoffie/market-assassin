import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

function makeAwards(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    'Award ID': `AWD_${i}`,
    'Recipient Name': `Vendor ${i}`,
    'Award Amount': 250_000,
    'Awarding Agency': `Civilian Agency ${i}`,
    'Awarding Sub Agency': `Civilian Sub ${i}`,
    'Awarding Office': `Civilian Office ${i}`,
    'Awarding Agency Code': `0${10 + i}`,
    'Awarding Sub Agency Code': `1${10 + i}`,
    'Place of Performance State Code': 'VA',
  }));
}

describe('POST /api/usaspending/find-agencies — setAsideFilterApplied reflects what was actually applied', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns setAsideFilterApplied=true when requested set-aside filter yields enough agencies without unrestricted broadening', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        const hasSetAside = Array.isArray(body?.filters?.set_aside_type_codes) && body.filters.set_aside_type_codes.length > 0;
        const results = hasSetAside && body.page === 1 ? makeAwards(25) : [];
        return new Response(
          JSON.stringify({ results, page_metadata: { hasNext: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await POST(
      new NextRequest('http://localhost/api/usaspending/find-agencies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessType: 'Women Owned', naicsCode: '541512' }),
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.agencies.length).toBeGreaterThanOrEqual(20);
    expect(json.setAsideFilterApplied).toBe(true);
  });

  it('returns setAsideFilterApplied=false when a sparse requested set-aside search broadens to unrestricted awards', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        const hasSetAside = Array.isArray(body?.filters?.set_aside_type_codes) && body.filters.set_aside_type_codes.length > 0;
        // Every set-aside-filtered pass returns 0 rows; only the unrestricted fallback returns awards.
        const results = !hasSetAside && body.page === 1 ? makeAwards(5) : [];
        return new Response(
          JSON.stringify({ results, page_metadata: { hasNext: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await POST(
      new NextRequest('http://localhost/api/usaspending/find-agencies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ businessType: 'Women Owned', naicsCode: '541512' }),
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.agencies.length).toBeGreaterThan(0);
    expect(json.wasAutoAdjusted).toBe(true);
    expect(json.setAsideFilterApplied).toBe(false);
  });

  it('returns setAsideFilterApplied=false when businessType was removed (unrestricted retry)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        const results = body.page === 1 ? makeAwards(3) : [];
        return new Response(
          JSON.stringify({ results, page_metadata: { hasNext: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await POST(
      new NextRequest('http://localhost/api/usaspending/find-agencies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ naicsCode: '541512' }),
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.setAsideFilterApplied).toBe(false);
  });
});
