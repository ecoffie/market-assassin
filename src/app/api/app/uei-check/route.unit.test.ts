/** /api/app/uei-check: auth-gated, unknown ≠ missing, cache-first confirmation, live SAM only on a mirror miss. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  authed: true,
  asClient: false,
  row: { uei: null } as { uei: string | null } | null,
  readError: null as null | { message: string },
  lookups: [] as Array<{ uei: string; cacheOnly: boolean }>,
  cache: null as null | Record<string, unknown>,
  live: null as null | Record<string, unknown>,
  allowed: true,
  readFor: '' as string,
}));

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) => (h.authed ? { authenticated: true, email } : { authenticated: false, error: 'Unauthorized' }),
}));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: 'ws-1', asClient: h.asClient }),
  clientNotificationEmail: (ws: string) => `client+${ws}@example.com`,
  getAppSupabase: () => ({
    from: () => ({ select: () => ({ eq: (_c: string, v: string) => ({ maybeSingle: async () => { h.readFor = v; return { data: h.row, error: h.readError }; } }) }) }),
  }),
}));
vi.mock('@/mcp/tools/sam-entity', () => ({
  lookupSamEntity: async (input: { uei: string }, opts: { cacheOnly?: boolean } = {}) => {
    h.lookups.push({ uei: input.uei, cacheOnly: !!opts.cacheOnly });
    return (opts.cacheOnly ? h.cache : h.live)!;
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: h.allowed, remaining: 0, limit: 20, resetAt: 0 }),
  rateLimitResponse: () => new Response('{}', { status: 429 }),
}));

const req = (q: string) => new NextRequest(`http://localhost/api/app/uei-check?${q}`);
const miss = { entity: null, _meta: { lookup_status: 'not_found', degraded: false } };
const hit = (name: string, source = 'local_registry') => ({ entity: { legalBusinessName: name }, _meta: { lookup_status: 'found', degraded: false, source, as_of: '2026-11-20' } });

describe('GET /api/app/uei-check', () => {
  beforeEach(() => {
    h.authed = true; h.asClient = false; h.row = { uei: null }; h.readError = null; h.lookups = []; h.cache = miss; h.live = miss; h.allowed = true; h.readFor = '';
  });

  it('requires the signed-in owner', async () => {
    h.authed = false;
    const { GET } = await import('./route');
    expect((await GET(req('email=pro@example.com'))).status).toBe(401);
  });

  it('reports has_uei for the caller, and for the active client in Coach Mode', async () => {
    const { GET } = await import('./route');
    expect(await (await GET(req('email=pro@example.com'))).json()).toMatchObject({ has_uei: false, as_client: false });
    h.row = { uei: 'ABC123DEF456' }; h.asClient = true;
    expect(await (await GET(req('email=pro@example.com'))).json()).toMatchObject({ has_uei: true, as_client: true });
    expect(h.readFor).toBe('client+ws-1@example.com');
  });

  it('a failed identity read is 503, never has_uei:false', async () => {
    h.readError = { message: 'down' };
    const { GET } = await import('./route');
    expect((await GET(req('email=pro@example.com'))).status).toBe(503);
  });

  it('rejects a malformed UEI without any lookup', async () => {
    const { GET } = await import('./route');
    const j = await (await GET(req('email=pro@example.com&uei=ABC'))).json();
    expect(j.resolution).toBe('malformed');
    expect(h.lookups).toHaveLength(0);
  });

  it('a mirror hit answers from the cache and never calls live SAM', async () => {
    h.cache = hit('Acme Federal LLC');
    const { GET } = await import('./route');
    const j = await (await GET(req('email=pro@example.com&uei=abc123def456'))).json();
    expect(j).toMatchObject({ resolution: 'found', legal_name: 'Acme Federal LLC', source: 'local_registry', as_of: '2026-11-20', uei: 'ABC123DEF456' });
    expect(h.lookups).toEqual([{ uei: 'ABC123DEF456', cacheOnly: true }]);
  });

  it('a mirror miss makes one rate-limited live check', async () => {
    h.live = hit('New Co Inc', 'sam_live');
    const { GET } = await import('./route');
    expect((await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json()).legal_name).toBe('New Co Inc');
    expect(h.lookups.map((l) => l.cacheOnly)).toEqual([true, false]);
    h.lookups = []; h.allowed = false;
    expect((await GET(req('email=pro@example.com&uei=ABC123DEF456'))).status).toBe(429);
    expect(h.lookups.map((l) => l.cacheOnly)).toEqual([true]);
  });

  it('an unreadable mirror still tries live SAM; a live miss is then unavailable, not not_found', async () => {
    h.cache = { entity: null, _meta: { lookup_status: 'lookup_failed', degraded: true } };
    const { GET } = await import('./route');
    expect((await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json()).resolution).toBe('unavailable');
    expect(h.lookups.map((l) => l.cacheOnly)).toEqual([true, false]);
    h.lookups = []; h.live = hit('Found Live LLC', 'sam_live');
    expect((await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json()).legal_name).toBe('Found Live LLC');
  });

  it('both sources agree it does not exist → not_found', async () => {
    const { GET } = await import('./route');
    expect((await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json()).resolution).toBe('not_found');
  });
});
