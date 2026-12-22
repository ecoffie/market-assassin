/**
 * Profile stats require the signed-in owner. Drives the real GET handler with a fake Supabase client that records every
 * table read and how user_notification_settings is matched, a scripted verifyClaimedIdentity, and a scripted Coach Mode
 * resolution (clientNotificationEmail is the real one).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Identity = { status: 'verified'; email: string; method: 'mi_session' } | { status: 'anonymous' } | { status: 'mismatch' };

const state = vi.hoisted(() => ({
  identity: { status: 'anonymous' } as Identity,
  workspace: { workspaceId: 'ws-own', asClient: false },
  tables: [] as string[],
  profileMatch: [] as Array<{ op: string; value: string }>,
  profile: { data: { naics_codes: ['541512'], keywords: [], agencies: [], location_states: [] } as unknown, error: null as unknown },
}));

function makeBuilder(table: string) {
  const resolveCount = async () => ({ data: null, count: 7, error: null });
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => resolveCount().then(onF, onR);
      if (prop === 'maybeSingle') return async () => state.profile;
      if (table === 'user_notification_settings' && (prop === 'ilike' || prop === 'eq')) {
        return (_col: string, value: string) => { state.profileMatch.push({ op: String(prop), value }); return proxy; };
      }
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => { state.tables.push(t); return makeBuilder(t); } }),
}));
vi.mock('@/lib/api-auth', async (orig) => {
  const real = await orig<typeof import('@/lib/api-auth')>();
  return { ...real, verifyClaimedIdentity: vi.fn(async () => state.identity) };
});
vi.mock('@/lib/app/workspace', async (orig) => {
  const real = await orig<typeof import('@/lib/app/workspace')>();
  return { ...real, resolveActiveWorkspace: vi.fn(async () => state.workspace) };
});

async function call(email: string, headers: Record<string, string> = {}) {
  const { GET } = await import('@/app/api/briefings/profile-stats/route');
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest(`https://getmindy.ai/api/briefings/profile-stats?email=${encodeURIComponent(email)}`, { headers }));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  state.identity = { status: 'anonymous' };
  state.workspace = { workspaceId: 'ws-own', asClient: false };
  state.tables = [];
  state.profileMatch = [];
  state.profile = { data: { naics_codes: ['541512'], keywords: [], agencies: [], location_states: [] }, error: null };
});

describe('profile stats require the signed-in owner', () => {
  it('no session: 401 before any profile is read', async () => {
    const { status, body } = await call('someone@example.com');
    expect(status).toBe(401);
    expect(body.auth_required).toBe(true);
    expect(state.tables).toEqual([]);
  });

  it("another person's session (mismatch): 401, nothing read", async () => {
    state.identity = { status: 'mismatch' };
    const { status } = await call('victim@example.com');
    expect(status).toBe(401);
    expect(state.tables).toEqual([]);
  });

  it("the owner's session: the owner's profile is read and the stats answer", async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    const { status, body } = await call('Owner@Example.com');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.stats.totalActiveMatching).toBe(7);
    expect(state.profileMatch).toEqual([{ op: 'ilike', value: 'owner@example.com' }]);
  });

  it('a coach acting as a client reads the CLIENT profile, as today', async () => {
    state.identity = { status: 'verified', email: 'coach@example.com', method: 'mi_session' };
    state.workspace = { workspaceId: 'ws-client-1', asClient: true };
    const { clientNotificationEmail } = await import('@/lib/app/workspace');
    const { status } = await call('coach@example.com', { 'x-active-workspace': 'ws-client-1' });
    expect(status).toBe(200);
    expect(state.profileMatch).toEqual([{ op: 'ilike', value: clientNotificationEmail('ws-client-1') }]);
  });
});

describe('the profile match is exact', () => {
  it('LIKE wildcards in the email match only themselves', async () => {
    state.identity = { status: 'verified', email: 'a_b%c@example.com', method: 'mi_session' };
    await call('a_b%c@example.com');
    expect(state.profileMatch).toEqual([{ op: 'ilike', value: 'a\\_b\\%c@example.com' }]);
  });

  it("an address with PostgREST's unescapable `*` uses an exact eq", async () => {
    state.identity = { status: 'verified', email: 'a*b@example.com', method: 'mi_session' };
    await call('a*b@example.com');
    expect(state.profileMatch).toEqual([{ op: 'eq', value: 'a*b@example.com' }]);
  });
});

describe('a failure is never read as none', () => {
  it('a failed profile read is 503 unavailable, not "no profile"', async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    state.profile = { data: null, error: { message: 'boom' } };
    const { status, body } = await call('owner@example.com');
    expect(status).toBe(503);
    expect(body.success).toBe(false);
    expect(body.hasProfile).toBeUndefined();
  });

  it('a real missing profile is still hasProfile:false', async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    state.profile = { data: null, error: null };
    const { status, body } = await call('owner@example.com');
    expect(status).toBe(200);
    expect(body.hasProfile).toBe(false);
  });
});
