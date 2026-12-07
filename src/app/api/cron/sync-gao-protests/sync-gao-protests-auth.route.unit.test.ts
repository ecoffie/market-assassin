/**
 * Cron auth for the GAO protest collector: /api/cron/dispatch sends `authorization: Bearer $CRON_SECRET` plus
 * `x-cron-dispatch: 1` and NEVER `x-vercel-cron` (the Decision Makers source's first scheduled fire 401'd on exactly
 * this). The route must accept the dispatcher's request and refuse everything else, and must not touch gao.gov
 * while its tables are missing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const reported = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async (...a: unknown[]) => { reported.calls.push(a); } }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const missing = { data: null, error: { message: 'relation does not exist' } };
      const b: Record<string, unknown> = {
        select: () => b, eq: () => b, in: () => b,
        maybeSingle: async () => missing,
        range: async () => missing,
      };
      return b;
    },
  }),
}));

const SECRET = 'test-cron-secret-value';
const req = (headers: Record<string, string>) => new NextRequest('http://localhost/api/cron/sync-gao-protests', { headers });
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
  reported.calls = [];
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});
afterEach(() => { fetchSpy.mockRestore(); });

describe('GET /api/cron/sync-gao-protests auth', () => {
  it('accepts the dispatcher request (Bearer CRON_SECRET + x-cron-dispatch, no x-vercel-cron)', async () => {
    const { GET } = await import('./route');
    const res = await GET(req({ authorization: `Bearer ${SECRET}`, 'x-cron-dispatch': '1' }));
    expect(res.status).not.toBe(401);
    // tables not applied yet -> 503, reported as an error, and no request to gao.gov
    expect(res.status).toBe(503);
    expect(reported.calls[0]?.[0]).toBe('sync-gao-protests');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('refuses a missing, wrong, or x-vercel-cron-only request with 401', async () => {
    const { GET } = await import('./route');
    expect((await GET(req({}))).status).toBe(401);
    expect((await GET(req({ authorization: 'Bearer wrong' }))).status).toBe(401);
    expect((await GET(req({ 'x-vercel-cron': '1' }))).status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('refuses everything when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET;
    const { GET } = await import('./route');
    expect((await GET(req({ authorization: 'Bearer ' }))).status).toBe(401);
  });
});
