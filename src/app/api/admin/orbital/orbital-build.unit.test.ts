import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/admin-identity', () => ({ verifyAdminAuth: vi.fn(async (_req: unknown, pw?: string | null) => (pw === 'right' ? { ok: true, actorEmail: 'admin', method: 'password' } : { ok: false, actorEmail: '', method: 'none' })) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 9, limit: 10, resetAt: 0 })), getClientIP: () => '1.2.3.4', rateLimitResponse: vi.fn() }));
vi.mock('@/lib/orbital/sources', () => ({ gatherOrbital: vi.fn(async () => ({})) }));
vi.mock('@/lib/orbital/state', () => ({ buildState: () => ({ generated_at: '2026-11-29T22:00:00.000Z' }) }));

const req = (pw?: string) => new NextRequest(new URL('/api/admin/orbital/state', 'https://getmindy.ai'), { headers: pw ? { 'x-admin-password': pw } : {} });
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('GET /api/admin/orbital/state reports the serving build', () => {
  it('signed in: build = VERCEL_GIT_COMMIT_SHA', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc123def');
    const { GET } = await import('./state/route');
    const r = await GET(req('right'));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ generated_at: '2026-11-29T22:00:00.000Z', build: 'abc123def' });
  });
  it('no build env: null (unknown), never an invented value', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '');
    const { GET } = await import('./state/route');
    expect((await (await GET(req('right'))).json()).build).toBeNull();
  });
  it('signed out: 401 with no build', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'abc123def');
    const { GET } = await import('./state/route');
    const r = await GET(req());
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Unauthorized' });
  });
});
