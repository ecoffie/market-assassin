/**
 * R1 for /api/usage, /api/usage/check and /api/usage/increment (Reviewer B follow-up, 2026-12-05).
 * Identity comes only from a verified session. The plaintext `ma_access_email` cookie and `?email=` /
 * body `email` are never identity; no session is 401 (never a fabricated "used 0 / limit 50").
 * Real token verification; the rate-limit store is in-memory.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const counts = new Map<string, number>();
const usageOf = (key: string) => {
  const used = counts.get(key) ?? 0;
  return { used, limit: 50, remaining: 50 - used, resetAt: 1_900_000_000 };
};
const bump = (key: string) => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
  const u = usageOf(key);
  return { allowed: u.remaining >= 0, limit: u.limit, remaining: u.remaining };
};
vi.mock('@/lib/rate-limit', () => ({
  getReportUsage: async (e: string) => usageOf(`reports:${e}`),
  getContentUsage: async (e: string) => usageOf(`content:${e}`),
  checkReportRateLimit: async (e: string) => bump(`reports:${e}`),
  checkContentRateLimit: async (e: string) => bump(`content:${e}`),
}));
// The routes on main read the cookie via next/headers; this mock lets the baseline measure their real
// behaviour instead of a request-scope throw. The fixed routes never import it.
let currentCookie: string | undefined;
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (n: string) => (n === 'ma_access_email' && currentCookie ? { name: n, value: currentCookie } : undefined) }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: { message: 'invalid JWT' } }) } }),
}));

let tokenFor: (email: string) => string;
let root: typeof import('./route');
let check: typeof import('./check/route');
let increment: typeof import('./increment/route');
beforeAll(async () => {
  process.env.TWO_FACTOR_SECRET = 'test-two-factor-secret-for-unit-tests';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'x';
  tokenFor = (await import('@/lib/two-factor-session')).createMIAuthSessionToken;
  root = await import('./route');
  check = await import('./check/route');
  increment = await import('./increment/route');
});
beforeEach(() => { counts.clear(); });

const VICTIM = 'victim@example.com';
const ME = 'me@example.com';
function req(url: string, opts: { method?: string; body?: unknown; cookie?: string; token?: string } = {}) {
  currentCookie = opts.cookie;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.cookie) headers.cookie = `ma_access_email=${encodeURIComponent(opts.cookie)}`;
  if (opts.token) headers['x-mi-auth-token'] = opts.token;
  return new NextRequest(`http://localhost${url}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

describe('usage routes: the plaintext cookie and ?email= are not identity', () => {
  it('increment with only the ma_access_email cookie is 401 and burns nobody\'s quota', async () => {
    const res = await increment.POST(req('/api/usage/increment', { method: 'POST', body: { type: 'reports' }, cookie: VICTIM }));
    expect(res.status).toBe(401);
    expect(counts.size).toBe(0);
  });

  it('increment with a body email and no session is 401 and burns nobody\'s quota', async () => {
    const res = await increment.POST(req('/api/usage/increment', { method: 'POST', body: { email: VICTIM, type: 'content' } }));
    expect(res.status).toBe(401);
    expect(counts.size).toBe(0);
  });

  it('check GET with ?email= and no session is 401', async () => {
    expect((await check.GET(req(`/api/usage/check?email=${VICTIM}`))).status).toBe(401);
  });

  it('check GET with only the cookie is 401', async () => {
    expect((await check.GET(req('/api/usage/check', { cookie: VICTIM }))).status).toBe(401);
  });

  it('check POST with a body email and no session is 401', async () => {
    expect((await check.POST(req('/api/usage/check', { method: 'POST', body: { email: VICTIM } }))).status).toBe(401);
  });

  it('usage GET with only the cookie is 401, and with ?email= is 401', async () => {
    expect((await root.GET(req('/api/usage', { cookie: VICTIM }))).status).toBe(401);
    expect((await root.GET(req(`/api/usage?email=${VICTIM}`))).status).toBe(401);
  });

  it('usage POST with a body email and no session is 401', async () => {
    expect((await root.POST(req('/api/usage', { method: 'POST', body: { action: 'check', email: VICTIM } }))).status).toBe(401);
  });
});

describe('usage routes: no session is 401, never a fabricated quota', () => {
  it('check GET with nothing is 401, not canGenerate true / used 0', async () => {
    const res = await check.GET(req('/api/usage/check'));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.canGenerate).toBeUndefined();
    expect(body.used).toBeUndefined();
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('usage GET with nothing is 401', async () => {
    expect((await root.GET(req('/api/usage'))).status).toBe(401);
  });
});

describe('usage routes: a verified session reads and increments its OWN counter', () => {
  it('increment uses the token email, even when the cookie names someone else', async () => {
    const res = await increment.POST(req('/api/usage/increment', { method: 'POST', body: { type: 'reports' }, cookie: VICTIM, token: tokenFor(ME) }));
    expect(res.status).toBe(200);
    expect(counts.get(`reports:${ME}`)).toBe(1);
    expect(counts.has(`reports:${VICTIM}`)).toBe(false);
  });

  it('a token plus a different claimed email is 401 (mismatch) on every route', async () => {
    const t = tokenFor(ME);
    expect((await increment.POST(req('/api/usage/increment', { method: 'POST', body: { email: VICTIM }, token: t }))).status).toBe(401);
    expect((await check.GET(req(`/api/usage/check?email=${VICTIM}`, { token: t }))).status).toBe(401);
    expect((await root.GET(req(`/api/usage?email=${VICTIM}`, { token: t }))).status).toBe(401);
    expect(counts.size).toBe(0);
  });

  it('check and usage report the session\'s real counts', async () => {
    counts.set(`content:${ME}`, 7);
    const c = await (await check.GET(req('/api/usage/check?type=content', { token: tokenFor(ME) }))).json();
    expect(c).toMatchObject({ success: true, used: 7, remaining: 43, canGenerate: true });
    const u = await (await root.GET(req('/api/usage', { token: tokenFor(ME) }))).json();
    expect(u.email).toBe(ME);
    expect(u.content.used).toBe(7);
  });
});
