/** /api/app/uei-check: auth-gated, unknown ≠ missing, one read of the stored company row, no live SAM call. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const h = vi.hoisted(() => ({
  authed: true,
  asClient: false,
  row: { uei: null } as { uei: string | null } | null,
  readError: null as null | { message: string },
  lookups: [] as unknown[][],
  answer: null as null | Record<string, unknown>,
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
vi.mock('@/mcp/tools/sam-entity', () => ({ lookupSamEntity: async (...a: unknown[]) => { h.lookups.push(a); return h.answer!; } }));

const req = (q: string) => new NextRequest(`http://localhost/api/app/uei-check?${q}`);
const miss = { entity: null, _meta: { lookup_status: 'not_found', degraded: false, as_of: '2026-11-30' } };

describe('GET /api/app/uei-check', () => {
  beforeEach(() => {
    h.authed = true; h.asClient = false; h.row = { uei: null }; h.readError = null; h.lookups = []; h.answer = miss; h.readFor = '';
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

  it('a stored company answers from one read, dated', async () => {
    h.answer = { entity: { legalBusinessName: 'Acme Federal LLC' }, _meta: { lookup_status: 'found', degraded: false, source: 'local_registry', as_of: '2026-11-20' } };
    const { GET } = await import('./route');
    const j = await (await GET(req('email=pro@example.com&uei=abc123def456'))).json();
    expect(j).toMatchObject({ resolution: 'found', legal_name: 'Acme Federal LLC', as_of: '2026-11-20', uei: 'ABC123DEF456' });
    expect(h.lookups).toEqual([[{ uei: 'ABC123DEF456' }]]);
  });

  it('a missing company → not_found with the copy date, after exactly one read', async () => {
    const { GET } = await import('./route');
    const j = await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json();
    expect(j).toMatchObject({ resolution: 'not_found', as_of: '2026-11-30' });
    expect(h.lookups).toHaveLength(1);
  });

  it('an unreadable table → unavailable, never not_found', async () => {
    h.answer = { entity: null, _meta: { lookup_status: 'lookup_failed', degraded: true } };
    const { GET } = await import('./route');
    expect((await (await GET(req('email=pro@example.com&uei=ABC123DEF456'))).json()).resolution).toBe('unavailable');
    expect(h.lookups).toHaveLength(1);
  });
});
