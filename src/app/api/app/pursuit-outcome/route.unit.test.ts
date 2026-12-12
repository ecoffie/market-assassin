import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const P = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const h = vi.hoisted(() => ({
  authed: true,
  pursuit: null as null | Record<string, unknown>,
  stored: null as null | Record<string, unknown>,
  resolve: vi.fn(),
  write: vi.fn(),
  loadArgs: [] as unknown[][],
}));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => (h.authed ? { ok: true } : { ok: false, response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }),
}));
vi.mock('@/lib/app/workspace', () => ({ getAppSupabase: () => ({}), resolveActiveWorkspace: async () => ({ workspaceId: 'ws-1' }) }));
vi.mock('@/lib/outcomes/resolver', async (orig) => ({ ...(await orig<typeof import('@/lib/outcomes/resolver')>()), resolvePursuitOutcome: (...a: unknown[]) => h.resolve(...a) }));
vi.mock('@/lib/outcomes/store', async (orig) => ({
  ...(await orig<typeof import('@/lib/outcomes/store')>()),
  loadOwnedPursuit: async (...a: unknown[]) => { h.loadArgs.push(a); return h.pursuit; },
  readOutcome: async () => h.stored,
  writeOutcome: (...a: unknown[]) => h.write(...a),
  supabaseResolverDeps: () => ({}),
}));

const req = (q: string) => new NextRequest(`http://localhost/api/app/pursuit-outcome?${q}`);
const RESOLVED = { outcome: 'awarded_other', evidence_class: 'CONFIRMED', solicitation_key: 'W912DY25R0042', awards: [], customer_uei_matched: null, cancellation: null, reason: null, checked_at: '2026-11-29T00:00:00.000Z', source_watermark: {} };

describe('GET /api/app/pursuit-outcome', () => {
  beforeEach(() => {
    process.env.PURSUIT_OUTCOMES = 'true';
    process.env.PURSUIT_OUTCOMES_ALLOWLIST = 'pro@example.com';
    h.authed = true; h.pursuit = { id: P, user_email: 'pro@example.com', workspace_id: null, notice_id: 'n1', family_id: null, stage: 'tracking' }; h.stored = null;
    h.resolve.mockReset(); h.resolve.mockResolvedValue(RESOLVED); h.write.mockReset(); h.write.mockResolvedValue(undefined); h.loadArgs = [];
  });

  it('is off unless PURSUIT_OUTCOMES=true', async () => {
    delete process.env.PURSUIT_OUTCOMES;
    const { GET } = await import('./route');
    expect((await GET(req(`email=pro@example.com&pursuit_id=${P}`))).status).toBe(404);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it('allowlist: flag on + empty allowlist = nobody; listed email (any case) = on; * = everyone; never computed when off', async () => {
    const { GET } = await import('./route');
    const q = (e: string) => req(`email=${encodeURIComponent(e)}&pursuit_id=${P}`);
    delete process.env.PURSUIT_OUTCOMES_ALLOWLIST;
    expect((await GET(q('pro@example.com'))).status).toBe(404);
    process.env.PURSUIT_OUTCOMES_ALLOWLIST = '';
    expect((await GET(q('pro@example.com'))).status).toBe(404);
    process.env.PURSUIT_OUTCOMES_ALLOWLIST = ' eric@x.com , other@x.com';
    expect((await GET(q('pro@example.com'))).status).toBe(404);
    expect(h.resolve).not.toHaveBeenCalled();
    expect(h.loadArgs).toEqual([]);
    process.env.PURSUIT_OUTCOMES_ALLOWLIST = 'eric@x.com, PRO@Example.com';
    expect((await GET(q('Pro@example.com'))).status).toBe(200);
    process.env.PURSUIT_OUTCOMES_ALLOWLIST = '*';
    expect((await GET(q('pro@example.com'))).status).toBe(200);
  });

  it('allowlist does not bypass auth: a listed email that is signed out is 401', async () => {
    h.authed = false;
    const { GET } = await import('./route');
    expect((await GET(req(`email=pro@example.com&pursuit_id=${P}`))).status).toBe(401);
  });

  it('one pursuit per request: a pursuit id is required; signed-out is 401; someone else\'s pursuit is 404 and never computed', async () => {
    const { GET } = await import('./route');
    expect((await GET(req('email=pro@example.com'))).status).toBe(400);
    h.authed = false;
    expect((await GET(req(`email=pro@example.com&pursuit_id=${P}`))).status).toBe(401);
    h.authed = true; h.pursuit = null;
    expect((await GET(req(`email=pro@example.com&pursuit_id=${P}`))).status).toBe(404);
    expect(h.resolve).not.toHaveBeenCalled();
    // + the Coach Mode context (asClient) so a coach's client pursuit loads as on main
    expect(h.loadArgs[0].slice(0, 4)).toEqual([{}, P, 'pro@example.com', 'ws-1']);
    expect(h.loadArgs[0][5]).toEqual({ asClient: undefined }); // the mocked resolveActiveWorkspace is not a client context
  });

  it('a fresh stored outcome is returned without recomputing', async () => {
    h.stored = { pursuit_id: P, ...RESOLVED, checked_at: new Date().toISOString(), confirmed_by_user: false };
    const { GET } = await import('./route');
    const body = await (await GET(req(`email=pro@example.com&pursuit_id=${P}`))).json();
    expect(body).toMatchObject({ success: true, recomputed: false });
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it('missing or due: computes for THIS pursuit only and stores it', async () => {
    const { GET } = await import('./route');
    const body = await (await GET(req(`email=pro@example.com&pursuit_id=${P}`))).json();
    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect((h.resolve.mock.calls[0] as unknown[])[0]).toMatchObject({ id: P });
    expect(h.write).toHaveBeenCalledWith({}, P, RESOLVED);
    expect(body).toMatchObject({ success: true, recomputed: true, outcome: { outcome: 'awarded_other' } });
  });

  it('a compute failure returns the last stored row, else not_established / source_unavailable (never no_award_yet)', async () => {
    h.resolve.mockRejectedValue(new Error('boom'));
    const { GET } = await import('./route');
    const none = await (await GET(req(`email=pro@example.com&pursuit_id=${P}`))).json();
    expect(none.outcome).toMatchObject({ outcome: 'not_established', reason: 'source_unavailable' });
    h.stored = { pursuit_id: P, ...RESOLVED, outcome: 'won', checked_at: '2026-01-01T00:00:00Z', confirmed_by_user: false };
    const old = await (await GET(req(`email=pro@example.com&pursuit_id=${P}`))).json();
    expect(old).toMatchObject({ stale: true, outcome: { outcome: 'won' } });
  });
});
