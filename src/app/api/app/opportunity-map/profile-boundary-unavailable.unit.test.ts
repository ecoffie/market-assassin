/**
 * "Matched to my profile" with confirmed agencies whose boundary cannot be built (the pairs view fails) must answer
 * "unavailable", never other agencies' work presented as the customer's (Codex on #3642). Drives the real GET handler
 * with a fake Supabase client. The page reads a non-success answer as "couldn't load" and never caches it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ pairsFail: true, profileFail: false, tables: [] as string[] }));

function makeBuilder(table: string) {
  const resolve = async () => {
    if (table === 'sam_active_agency_pairs') {
      return state.pairsFail
        ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
        : { data: [{ department: 'COMMERCE, DEPARTMENT OF', sub_tier: 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY' }], error: null };
    }
    return { data: [], count: 0, error: null };
  };
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => resolve().then(onF, onR);
      if (prop === 'maybeSingle') {
        return async () => (table !== 'user_notification_settings' ? { data: null, error: null }
          : state.profileFail ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
          : { data: { naics_codes: ['541512'], location_states: [], agencies: ['NIST'], agencies_source: 'user_confirmed' }, error: null });
      }
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => { state.tables.push(t); return makeBuilder(t); } }),
}));
// Profile scope requires the signed-in owner on main (#3644); this test is about the boundary, so the owner is signed in.
vi.mock('@/lib/api-auth', async (orig) => {
  const real = await orig<typeof import('@/lib/api-auth')>();
  return { ...real, verifyUserOwnsEmail: vi.fn(async (_r: unknown, email: string) => ({ authenticated: true, email })) };
});
vi.mock('@/lib/gov-contacts/dodaac-directory', async (orig) => {
  const real = await orig<typeof import('@/lib/gov-contacts/dodaac-directory')>();
  return { ...real, loadDodaacEarlySignal: async () => new Map() };
});
vi.mock('@/lib/opportunities/early-signal-pins', async (orig) => {
  const real = await orig<typeof import('@/lib/opportunities/early-signal-pins')>();
  return { ...real, decorateWithEarlySignal: async <T,>(pins: T[]) => pins };
});

async function call(extra: string) {
  const { GET } = await import('@/app/api/app/opportunity-map/route');
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest(`https://getmindy.ai/api/app/opportunity-map?bbox=-125,24,-66,50&status=active&scope=profile&email=owner%40example.com${extra}`));
  return { status: res.status, body: await res.json() };
}

beforeEach(async () => {
  state.pairsFail = true;
  state.profileFail = false;
  state.tables = [];
  (await import('@/lib/opportunities/profile-agency-boundary')).resetAgencyPairsCache();
});

describe('a confirmed-agency boundary that cannot be built is "unavailable", never the unbounded market', () => {
  it('pairs view fails → 503 profileBoundaryUnavailable, and no opportunities are read', async () => {
    const { status, body } = await call('');
    expect(status).toBe(503);
    expect(body).toMatchObject({ success: false, profileBoundaryUnavailable: true });
    expect(body.pins).toBeUndefined();
    expect(state.tables).not.toContain('sam_opportunities');
  });

  it('an agency picked on the Map replaces the boundary, so the failing view does not block it', async () => {
    const { status, body } = await call('&agency=NASA');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
  });

  it('pairs view works → the bounded market answers', async () => {
    state.pairsFail = false;
    const { status, body } = await call('');
    expect(status).toBe(200);
    expect(body.profileAgencyBoundary).toMatchObject({ state: 'applied' });
  });
});

describe('a failed profile read under "my profile" is unavailable, never the unscoped market (Max on #3642)', () => {
  it('the profile read fails → 503 profileUnavailable, and no opportunities are read', async () => {
    state.profileFail = true;
    const { status, body } = await call('');
    expect(status).toBe(503);
    expect(body).toMatchObject({ success: false, profileUnavailable: true });
    expect(state.tables).not.toContain('sam_opportunities');
  });

  it('the same failure fails closed even with an agency pick: the profile NAICS cannot be honoured either', async () => {
    state.profileFail = true;
    const { status } = await call('&agency=NASA');
    expect(status).toBe(503);
  });
});

describe('a bypassed boundary never reads the view and is reported as bypassed (Reviewer B on #3642)', () => {
  it('an agency pick with a failing view: 200, the view is not read, state is bypassed by agency', async () => {
    const { status, body } = await call('&agency=NASA');
    expect(status).toBe(200);
    expect(state.tables).not.toContain('sam_active_agency_pairs');
    expect(body.profileAgencyBoundary).toEqual({ state: 'bypassed', bypassedBy: 'agency' });
  });

  it('a market-naming query with a failing view: 200, the view is not read, state is bypassed by query', async () => {
    const { status, body } = await call('&q=USDA%20janitorial');
    expect(status).toBe(200);
    expect(state.tables).not.toContain('sam_active_agency_pairs');
    expect(body.profileAgencyBoundary).toEqual({ state: 'bypassed', bypassedBy: 'query' });
  });
});
