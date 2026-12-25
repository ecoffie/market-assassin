/**
 * Profile scope requires the signed-in owner. Drives the real GET handler with a fake Supabase client that records
 * every table it reads, and a scripted verifyUserOwnsEmail. Three cases:
 *   - no (or another person's) session + scope=profile → 401 "sign in", and NO profile is read;
 *   - the owner's session + scope=profile → the profile is read and the map answers;
 *   - no scope=profile → unchanged: no session needed, no auth check, the map answers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  tables: [] as string[],
  auth: { authenticated: false, email: null as string | null, error: 'No valid authentication found' as string | undefined },
  authCalls: [] as string[],
}));

function makeBuilder(table: string) {
  const resolve = async () => {
    if (table === 'user_notification_settings') return { data: { naics_codes: ['541512'], location_states: [] }, error: null };
    return { data: [], count: 0, error: null };
  };
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => resolve().then(onF, onR);
      if (prop === 'maybeSingle' || prop === 'single') return () => resolve();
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
  return { ...real, verifyUserOwnsEmail: vi.fn(async (_req: unknown, email: string) => { state.authCalls.push(email); return state.auth; }) };
});
vi.mock('@/lib/gov-contacts/dodaac-directory', async (orig) => {
  const real = await orig<typeof import('@/lib/gov-contacts/dodaac-directory')>();
  return { ...real, loadDodaacEarlySignal: async () => new Map() };
});
vi.mock('@/lib/opportunities/early-signal-pins', async (orig) => {
  const real = await orig<typeof import('@/lib/opportunities/early-signal-pins')>();
  return { ...real, decorateWithEarlySignal: async <T,>(pins: T[]) => pins };
});

async function call(query: string) {
  const { GET } = await import('@/app/api/app/opportunity-map/route');
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest(`https://getmindy.ai/api/app/opportunity-map?bbox=-125,24,-66,50&status=active${query}`));
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  state.tables = [];
  state.authCalls = [];
  state.auth = { authenticated: false, email: null, error: 'No valid authentication found' };
});

describe('profile scope requires the signed-in owner', () => {
  it('no session: a clear sign-in refusal, and no profile is read', async () => {
    const { status, body } = await call('&scope=profile&email=someone%40example.com');
    expect(status).toBe(401);
    expect(body).toMatchObject({ success: false, signInRequired: true });
    expect(body.pins).toBeUndefined();
    expect(state.authCalls).toEqual(['someone@example.com']);
    expect(state.tables).not.toContain('user_notification_settings');
    expect(state.tables).not.toContain('sam_opportunities');
  });

  it("another person's session (email mismatch): refused the same way", async () => {
    state.auth = { authenticated: false, email: null, error: 'Email mismatch with session' };
    const { status, body } = await call('&scope=profile&email=victim%40example.com');
    expect(status).toBe(401);
    expect(body.signInRequired).toBe(true);
    expect(state.tables).not.toContain('user_notification_settings');
  });

  it('scope=profile with no email at all is refused, never the unscoped market', async () => {
    const { status } = await call('&scope=profile');
    expect(status).toBe(401);
    expect(state.tables).not.toContain('sam_opportunities');
  });

  it("the owner's session: the profile is read and the map answers", async () => {
    state.auth = { authenticated: true, email: 'owner@example.com', error: undefined };
    const { status, body } = await call('&scope=profile&email=owner%40example.com');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(state.tables).toContain('user_notification_settings');
  });

  it('scope is read case-insensitively: scope=PROFILE without a session is refused too (#3644 review)', async () => {
    const { status, body } = await call('&scope=PROFILE&email=someone%40example.com');
    expect(status).toBe(401);
    expect(body.signInRequired).toBe(true);
    expect(state.tables).not.toContain('user_notification_settings');
  });

  it('without scope=profile nothing changes: no auth check, no profile read, the map answers', async () => {
    const { status, body } = await call('');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(state.authCalls).toEqual([]);
    expect(state.tables).not.toContain('user_notification_settings');
  });
});
