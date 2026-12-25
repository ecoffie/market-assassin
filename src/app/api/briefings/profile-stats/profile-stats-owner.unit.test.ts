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
  /** Per Supabase client (one per request), in creation order: does every count query fail? */
  clientFails: [] as boolean[],
  workspaceThrows: false,
}));

function makeBuilder(table: string, fails = false) {
  // A short wait so two concurrent requests interleave their count queries.
  const resolveCount = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return fails ? { data: null, count: null, error: { message: 'statement timeout' } } : { data: null, count: 7, error: null };
  };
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
  createClient: () => {
    const fails = state.clientFails.shift() ?? false;
    return { from: (t: string) => { state.tables.push(t); return makeBuilder(t, fails); } };
  },
}));
vi.mock('@/lib/api-auth', async (orig) => {
  const real = await orig<typeof import('@/lib/api-auth')>();
  return { ...real, verifyClaimedIdentity: vi.fn(async () => state.identity) };
});
vi.mock('@/lib/app/workspace', async (orig) => {
  const real = await orig<typeof import('@/lib/app/workspace')>();
  return { ...real, resolveActiveWorkspace: vi.fn(async () => {
    if (state.workspaceThrows) throw new Error('mi_beta_team_members read failed');
    return state.workspace;
  }) };
});

import { verifyClaimedIdentity } from '@/lib/api-auth';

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
  state.clientFails = [];
  state.workspaceThrows = false;
  vi.mocked(verifyClaimedIdentity).mockClear();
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

describe('review follow-ups (#3647)', () => {
  it('the identity check is given the claimed email, so a mismatch can be detected', async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    await call('Owner@Example.com');
    const [req, claimed] = vi.mocked(verifyClaimedIdentity).mock.calls[0];
    expect(req).toBeTruthy();
    expect(claimed).toBe('owner@example.com');
  });

  it('a failed workspace read answers 503 unavailable, never an unhandled 500', async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    state.workspaceThrows = true;
    const { status, body } = await call('owner@example.com');
    expect(status).toBe(503);
    expect(body).toMatchObject({ success: false });
    expect(state.tables).not.toContain('user_notification_settings');
  });

  it("concurrent requests never share the degraded flag: one request's failed counts do not mark another", async () => {
    state.identity = { status: 'verified', email: 'owner@example.com', method: 'mi_session' };
    state.clientFails = [true, false]; // first request's counts fail, second's succeed
    const [a, b] = await Promise.all([call('owner@example.com'), call('owner@example.com')]);
    expect(a.body.degraded).toBe(true);
    expect(b.body.degraded).toBeUndefined();
    expect(b.body.stats.totalActiveMatching).toBe(7);
  });
});
