/**
 * Orbital routes require admin auth: signed out = 401 with no data, and nothing is gathered or written.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gather = vi.fn();
const upsert = vi.fn();
vi.mock('@/lib/admin-identity', () => ({ verifyAdminAuth: vi.fn(async (_req: unknown, pw?: string | null) => (pw === 'right' ? { ok: true, actorEmail: 'admin', method: 'password' } : { ok: false, actorEmail: '', method: 'none' })) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 9, limit: 10, resetAt: 0 })), getClientIP: () => '1.2.3.4', rateLimitResponse: vi.fn() }));
vi.mock('@/lib/orbital/sources', () => ({ gatherOrbital: (...a: unknown[]) => gather(...a) }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({ from: () => ({ upsert: (...a: unknown[]) => { upsert(...a); return Promise.resolve({ error: null, count: 1 }); }, delete: () => ({ eq: () => Promise.resolve({ error: null, count: 1 }) }) }) }) }));

const req = (url: string, init: RequestInit = {}) => new NextRequest(new URL(url, 'https://getmindy.ai'), init);

beforeEach(() => { gather.mockReset(); upsert.mockReset(); });

describe('GET /api/admin/orbital/state', () => {
  it('signed out: 401, no data, nothing gathered', async () => {
    const { GET } = await import('./state/route');
    const r = await GET(req('/api/admin/orbital/state'));
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Unauthorized' });
    expect(gather).not.toHaveBeenCalled();
  });
  it('a password in the URL is ignored (header only)', async () => {
    const { GET } = await import('./state/route');
    expect((await GET(req('/api/admin/orbital/state?password=right'))).status).toBe(401);
  });
});

describe('the Orbital writer token (x-orbital-token); stored actor stays release-bay-writer', () => {
  const TOKEN = 't'.repeat(40);
  const post = (headers: Record<string, string>, body: unknown) => req('/api/admin/orbital/status', { method: 'POST', headers, body: JSON.stringify(body) });
  it('writes on the status route with updated_by release-bay-writer; approved is still dropped', async () => {
    process.env.ORBITAL_WRITER_TOKEN = TOKEN;
    const { POST } = await import('./status/route');
    const r = await POST(post({ 'x-orbital-token': TOKEN }, { kind: 'batch', items: [{ pr: '#1' }], approved: true, say: 'merge batch' }));
    expect(r.status).toBe(200);
    expect(upsert.mock.calls[0]![0]).toMatchObject({ key: 'batch', state: 'pending', updated_by: 'release-bay-writer' });
    expect(upsert.mock.calls[0]![0].data).not.toHaveProperty('approved');
  });
  it('a wrong token is 401 and never falls back to the admin password; unset env is 401', async () => {
    const { POST } = await import('./status/route');
    process.env.ORBITAL_WRITER_TOKEN = TOKEN;
    expect((await POST(post({ 'x-orbital-token': 'wrong', 'x-admin-password': 'right' }, { kind: 'agent', agent: 'design', state: 'working' }))).status).toBe(401);
    delete process.env.ORBITAL_WRITER_TOKEN;
    expect((await POST(post({ 'x-orbital-token': TOKEN }, { kind: 'agent', agent: 'design', state: 'working' }))).status).toBe(401);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('the token does nothing on the state route (reads stay admin-only)', async () => {
    process.env.ORBITAL_WRITER_TOKEN = TOKEN;
    const { GET } = await import('./state/route');
    expect((await GET(req('/api/admin/orbital/state', { headers: { 'x-orbital-token': TOKEN } }))).status).toBe(401);
    expect(gather).not.toHaveBeenCalled();
    delete process.env.ORBITAL_WRITER_TOKEN;
  });
});

describe('POST /api/admin/orbital/status', () => {
  it('signed out: 401 and nothing written', async () => {
    const { POST } = await import('./status/route');
    const r = await POST(req('/api/admin/orbital/status', { method: 'POST', body: JSON.stringify({ kind: 'agent', agent: 'design', state: 'working' }) }));
    expect(r.status).toBe(401);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('signed in: a valid write is stored with emails stripped; an invalid one is 400', async () => {
    const { POST } = await import('./status/route');
    const ok = await POST(req('/api/admin/orbital/status', { method: 'POST', headers: { 'x-admin-password': 'right' }, body: JSON.stringify({ kind: 'agent', agent: 'design', state: 'working', job: 'ping a@b.co' }) }));
    expect(ok.status).toBe(200);
    expect(upsert.mock.calls[0]![0]).toMatchObject({ key: 'agent:design', job: 'ping [email removed]' });
    const bad = await POST(req('/api/admin/orbital/status', { method: 'POST', headers: { 'x-admin-password': 'right' }, body: JSON.stringify({ kind: 'agent', agent: 'nobody', state: 'working' }) }));
    expect(bad.status).toBe(400);
  });
});
