// @vitest-environment jsdom
/**
 * Q6 (Reviewer B on #3020): a Supabase outage on the SDK's OWN token refresh must not sign anyone out.
 *
 * Runs the real browser client (getSupabase → supabase-js / auth-js) against a scripted network, with an
 * expired access token in localStorage so getSession() refreshes. Before the fix, auth-js removed the stored
 * session on a JSON 500 / 429 refresh answer (only a thrown fetch and 502/503/504 counted as retryable).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isRefreshTokenRequest, withRefreshOutageGuard } from './refresh-outage-fetch';

const URL_BASE = 'https://abcd.supabase.co';
const STORAGE_KEY = 'sb-abcd-auth-token';
const nowSec = () => Math.floor(Date.now() / 1000);
const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'person@example.test', app_metadata: {}, user_metadata: {}, created_at: '2030-01-01T00:00:00Z' };
const session = (access: string, refresh: string, expiresAt: number) => ({
  access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600, expires_at: expiresAt, user,
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let refreshReplies: Array<() => Response>;
let refreshCalls: number;
let client: SupabaseClient | null = null;

beforeEach(() => {
  localStorage.clear();
  refreshCalls = 0;
  refreshReplies = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/auth/v1/token') && url.includes('grant_type=refresh_token')) {
      refreshCalls++;
      const next = refreshReplies.length > 1 ? refreshReplies.shift()! : refreshReplies[0];
      if (!next) throw new Error('unscripted refresh');
      return next();
    }
    return json(200, {});
  }) as typeof fetch;
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', URL_BASE);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key');
});
/** Script the refresh answers FIRST: the client refreshes an expired session as soon as it is created. */
async function boot(replies: Array<() => Response>): Promise<SupabaseClient> {
  refreshReplies = replies;
  vi.resetModules();
  // An EXPIRED access token: the client must refresh it.
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session('old-access', 'old-refresh', nowSec() - 60)));
  client = (await import('./client')).getSupabase()!;
  return client;
}
afterEach(async () => {
  await client?.auth.stopAutoRefresh();
  client = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Wrap a promise so its settlement can be polled while fake time advances. */
function settled<T>(p: Promise<T>) { const box = { done: false, p }; p.finally(() => { box.done = true; }); return box; }
async function drain(box: { done: boolean }) {
  for (let i = 0; i < 120 && !box.done; i++) await vi.advanceTimersByTimeAsync(500);
}
const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');

describe('the SDK refresh during an outage keeps the stored session', () => {
  it('a JSON 500, then a 200 on retry → refreshed session, never signed out', async () => {
    const c = await boot([
      () => json(500, { code: 500, error_code: 'unexpected_failure', msg: 'Unexpected failure' }),
      () => json(200, session('new-access', 'new-refresh', nowSec() + 3600)),
    ]);
    const { data } = await c.auth.getSession();
    expect(data.session?.access_token).toBe('new-access');
    expect(stored()?.refresh_token).toBe('new-refresh');
    expect(refreshCalls).toBeGreaterThanOrEqual(2);
  });

  it('a 429 for the whole retry window → the stored session is kept, getSession reports the error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const c = await boot([() => json(429, { code: 429, error_code: 'over_request_rate_limit', msg: 'Too many requests' })]);
    const pending = settled(c.auth.getSession());
    await drain(pending);
    const { data, error } = await pending.p;
    expect(data.session).toBeNull();
    expect(error).toBeTruthy();
    expect(stored()?.refresh_token).toBe('old-refresh');
  });

  it('a JSON 503-class 500 that persists → still kept', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const c = await boot([() => json(500, { code: 500, msg: 'Database error' })]);
    const pending = settled(c.auth.getSession());
    await drain(pending);
    await pending.p;
    expect(stored()?.refresh_token).toBe('old-refresh');
  });
});

describe('a real refusal still signs out (unchanged)', () => {
  it('400 invalid refresh token → the stored session is removed', async () => {
    const c = await boot([() => json(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' })]);
    const { data } = await c.auth.getSession();
    expect(data.session).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('withRefreshOutageGuard only touches the refresh grant', () => {
  it('passes through a 500 on any other request', async () => {
    const guarded = withRefreshOutageGuard(async () => json(500, {}));
    expect((await guarded(`${URL_BASE}/rest/v1/user_profiles`)).status).toBe(500);
    expect((await guarded(`${URL_BASE}/auth/v1/token?grant_type=password`)).status).toBe(500);
  });
  it('recognises only POST /auth/v1/token?grant_type=refresh_token', () => {
    expect(isRefreshTokenRequest(`${URL_BASE}/auth/v1/token?grant_type=refresh_token`)).toBe(true);
    expect(isRefreshTokenRequest(`${URL_BASE}/auth/v1/user`)).toBe(false);
    expect(isRefreshTokenRequest('not a url')).toBe(false);
  });
});
