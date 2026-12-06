/**
 * R1 for POST /api/generate (Reviewer A follow-up on #3008, 2026-12-05). The generation call itself must take
 * identity from a verified session: the body `userEmail` used to choose whose content quota to spend (and whose
 * library to write), and a request with no email ran on an IP limit with no session at all, so "require sign-in"
 * was browser-only. Real token verification; rate limiting and the LLM are stubbed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const contentCalls: string[] = [];
const ipCalls: string[] = [];
vi.mock('@/lib/rate-limit', () => ({
  checkContentRateLimit: vi.fn(async (e: string) => { contentCalls.push(e); return { allowed: true, limit: 50, remaining: 49, resetAt: 0 }; }),
  checkIPRateLimit: vi.fn(async (ip: string) => { ipCalls.push(ip); return { allowed: true, limit: 10, remaining: 9, resetAt: 0 }; }),
  getClientIP: () => '203.0.113.7',
  rateLimitResponse: () => new Response('limited', { status: 429 }),
}));
vi.mock('@/lib/abuse-detection', () => ({ trackGeneration: vi.fn() }));
vi.mock('@/lib/utils/pain-points', () => ({ getPainPointsForAgency: () => [], categorizePainPoints: () => ({}) }));
vi.mock('@/lib/utils/humanize-post', () => ({ humanizePost: (s: string) => s }));
vi.mock('@/lib/llm/call-llm', () => ({ callLLM: vi.fn(async () => ({ text: '' })) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: { message: 'invalid JWT' } }) } }),
}));

let tokenFor: (email: string) => string;
let POST: typeof import('./route').POST;
beforeAll(async () => {
  process.env.TWO_FACTOR_SECRET = 'test-two-factor-secret-for-unit-tests';
  process.env.GROQ_API_KEY = 'test';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'x';
  tokenFor = (await import('@/lib/two-factor-session')).createMIAuthSessionToken;
  POST = (await import('./route')).POST;
});
beforeEach(() => { contentCalls.length = 0; ipCalls.length = 0; });

const VICTIM = 'victim@example.com';
const ME = 'me@example.com';
// targetAgencies: [] makes an authorized request stop at the 400 "select an agency" check, after the auth and
// rate-limit steps, so no generation runs.
function gen(body: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['x-mi-auth-token'] = token;
  return POST(new NextRequest('http://localhost/api/generate', {
    method: 'POST', headers, body: JSON.stringify({ targetAgencies: [], numPosts: 3, ...body }),
  }));
}

describe('/api/generate: identity comes only from a verified session', () => {
  it('no session and no email is 401, with no IP-limited anonymous generation', async () => {
    const res = await gen({});
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(ipCalls).toEqual([]);
    expect(contentCalls).toEqual([]);
  });

  it('a body userEmail with no session is 401 and spends nobody\'s quota', async () => {
    const res = await gen({ userEmail: VICTIM });
    expect(res.status).toBe(401);
    expect(contentCalls).toEqual([]);
  });

  it('a session for one account plus another account\'s userEmail is 401 (mismatch)', async () => {
    const res = await gen({ userEmail: VICTIM }, tokenFor(ME));
    expect(res.status).toBe(401);
    expect(contentCalls).toEqual([]);
  });

  it('a verified session passes auth and spends ITS OWN content quota', async () => {
    const res = await gen({}, tokenFor(ME));
    expect(res.status).toBe(400); // past auth + rate limit, stopped by the empty-agency check
    expect(contentCalls).toEqual([ME]);
    expect(ipCalls).toEqual([]);
  });

  it('a verified session with its own email claimed is accepted', async () => {
    const res = await gen({ userEmail: ME.toUpperCase() }, tokenFor(ME));
    expect(res.status).toBe(400);
    expect(contentCalls).toEqual([ME]);
  });
});
