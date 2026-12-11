/**
 * Regression tests for #3028 — GET /api/app/shortlist and Opportunity Map must send
 * the anonymous ownership id via the `x-mindy-anon-id` header instead of `?anonId=` in the URL,
 * and mark GET responses `Cache-Control: no-store` so URL-keyed caches never leak shortlists.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const ANON = 'anon:57b9d751-9451-40c8-9f3e-2b1c4d5e6f70';
const NID = '313550655dcd4916a7700cb5c8f0ab68';

const mocks = vi.hoisted(() => ({
  session: { ok: false as boolean, email: '' as string },
  anonIds: ['313550655dcd4916a7700cb5c8f0ab68'] as string[] | null,
  accountIds: ['acct-notice-1'] as string[] | null,
  listAnonCalls: [] as string[],
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({}),
}));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => (
    mocks.session.ok
      ? { ok: true, session: { email: mocks.session.email } }
      : { ok: false, response: new Response(null, { status: 401 }) }
  ),
}));

vi.mock('@/lib/shortlist/anon-shortlist', async (orig) => {
  const actual = await orig<typeof import('@/lib/shortlist/anon-shortlist')>();
  return {
    ...actual,
    listAnonShortlist: async (_db: unknown, anonId: string) => {
      mocks.listAnonCalls.push(anonId);
      return mocks.anonIds;
    },
    listAccountShortlist: async () => mocks.accountIds,
  };
});

import { GET } from './route';

const MAP = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');

const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
});

afterAll(() => {
  if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
  if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
});

beforeEach(() => {
  mocks.session = { ok: false, email: '' };
  mocks.anonIds = [NID];
  mocks.accountIds = ['acct-notice-1'];
  mocks.listAnonCalls = [];
});

describe('#3028 shortlist GET reads anon ownership id from x-mindy-anon-id header', () => {
  it('accepts x-mindy-anon-id header without ?anonId= in the URL and sends Cache-Control: no-store', async () => {
    const req = new NextRequest('https://mindy.test/api/app/shortlist', {
      headers: { 'x-mindy-anon-id': ANON },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/i);
    const body = await res.json();
    expect(body).toEqual({ success: true, noticeIds: [NID] });
    expect(mocks.listAnonCalls).toEqual([ANON]);
  });

  it('rejects a malformed x-mindy-anon-id header instead of falling back to ?anonId=', async () => {
    const req = new NextRequest(`https://mindy.test/api/app/shortlist?anonId=${encodeURIComponent(ANON)}`, {
      headers: { 'x-mindy-anon-id': 'not-a-valid-anon-id' },
    });
    const res = await GET(req);
    expect(res.status).toBe(400);
    expect(mocks.listAnonCalls).toHaveLength(0);
  });

  it('still accepts legacy ?anonId= when no x-mindy-anon-id header is sent (rollout compatibility) with no-store', async () => {
    const req = new NextRequest(`https://mindy.test/api/app/shortlist?anonId=${encodeURIComponent(ANON)}`);
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/i);
    expect(mocks.listAnonCalls).toEqual([ANON]);
  });

  it('marks signed-in GET responses Cache-Control: no-store as well', async () => {
    mocks.session = { ok: true, email: 'buyer@example.com' };
    const req = new NextRequest('https://mindy.test/api/app/shortlist');
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/no-store/i);
    expect(await res.json()).toEqual({ success: true, noticeIds: ['acct-notice-1'] });
  });

  it('Opportunity Map __loadAnonShortlist sends x-mindy-anon-id header and never puts anonId in the URL', async () => {
    expect(MAP).not.toContain('/api/app/shortlist?anonId=');

    const start = MAP.indexOf('window.__loadAnonShortlist=function(){');
    const end = MAP.indexOf('window.__claimAnonShortlist=function', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const snippet = MAP.slice(start, end).replace(/\\\\/g, '\\');

    const sent: Array<{ url: string; headers?: Record<string, string> }> = [];
    const marked: string[][] = [];
    const win: Record<string, unknown> = {};

    const runner = new Function(
      'window', 'tok', '_signedInEmail', '_anonKey', '_markSaved', 'fetch',
      `${snippet}; window.__loadAnonShortlist();`,
    );
    runner(
      win,
      () => null,
      () => '',
      () => ANON,
      (ids: string[]) => marked.push(ids),
      (url: string, init?: { headers?: Record<string, string> }) => {
        sent.push({ url, headers: init?.headers });
        return Promise.resolve({ json: () => Promise.resolve({ success: true, noticeIds: [NID] }) });
      },
    );

    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('/api/app/shortlist');
    expect(sent[0].url).not.toContain('anonId');
    expect(sent[0].headers).toEqual({ 'x-mindy-anon-id': ANON });
    expect(marked).toEqual([[NID]]);
  });
});
