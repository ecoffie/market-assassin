/**
 * During a Supabase outage the Mindy session mint must answer 503 auth_unavailable, never 401.
 *
 * The client treats 401 from /api/auth/mindy-session as "your session is bad" and signs the
 * user out. Before this fix verifyUserSession() reported every getUser() failure — including a
 * thrown fetch / 5xx from Supabase — as an auth failure, so an outage signed people out.
 *
 * Drives the REAL verifyUserSession and the REAL route handlers; only Supabase's getUser is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AuthApiError, AuthRetryableFetchError, AuthUnknownError } from '@supabase/auth-js';

const getUser = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', async (orig) => ({
  ...(await orig<typeof import('@supabase/supabase-js')>()),
  createClient: () => ({ auth: { getUser } }),
}));
// Side effects of a successful mint that are irrelevant here.
vi.mock('@/lib/mcp/referrals', () => ({ qualifyReferralFromRequest: vi.fn(async () => {}) }));
vi.mock('@/lib/attribution/claim-from-request', () => ({ scheduleAttributionClaim: vi.fn() }));
vi.mock('@/lib/mcp/registration-grant', () => ({ scheduleRegistrationGrant: vi.fn() }));
vi.mock('@/lib/signup-events', () => ({ scheduleAccountVerified: vi.fn() }));
vi.mock('@/lib/mindy/free-profile', () => ({ ensureMindyFreeProfile: vi.fn(async () => {}) }));

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'service-role';
// Sign-in material is keyed by TWO_FACTOR_SECRET only (no ADMIN_PASSWORD fallback).
process.env.TWO_FACTOR_SECRET ||= 'test-secret';

import { verifyUserSession } from '@/lib/api-auth';
import { POST as miSession } from './route';
import { POST as mindySession } from '../mindy-session/route';
import { POST as completeSignup } from '../mindy-complete-signup/route';

const req = (path: string, auth: string | null = 'Bearer supabase-access-token') =>
  new NextRequest(`https://getmindy.ai${path}`, {
    method: 'POST',
    headers: auth ? { authorization: auth } : {},
  });

const okUser = { data: { user: { email: 'Person@Example.test', created_at: '2026-01-01T00:00:00Z', app_metadata: { provider: 'google' } } }, error: null };
const failWith = (error: unknown) => ({ data: { user: null }, error });

beforeEach(() => { getUser.mockReset(); });

describe('verifyUserSession — outcome reason', () => {
  it('authenticated on a good token (unchanged)', async () => {
    getUser.mockResolvedValue(okUser);
    const r = await verifyUserSession(req('/x'));
    expect(r).toMatchObject({ authenticated: true, email: 'person@example.test', method: 'session' });
  });

  it.each([
    ['retryable fetch error (status 0)', () => getUser.mockResolvedValue(failWith(new AuthRetryableFetchError('fetch failed', 0)))],
    ['503 from Supabase', () => getUser.mockResolvedValue(failWith(new AuthRetryableFetchError('unavailable', 503)))],
    ['HTML 500 (unknown error)', () => getUser.mockResolvedValue(failWith(new AuthUnknownError('bad json', null)))],
    ['getUser throws', () => getUser.mockRejectedValue(new TypeError('fetch failed'))],
  ])('%s → not authenticated, reason unavailable', async (_l, arrange) => {
    arrange();
    const r = await verifyUserSession(req('/x'));
    expect(r.authenticated).toBe(false); // fail CLOSED: never access
    expect(r.email).toBeNull();
    expect(r.reason).toBe('unavailable');
  });

  it.each([
    ['403 bad_jwt', () => getUser.mockResolvedValue(failWith(new AuthApiError('invalid JWT', 403, 'bad_jwt')))],
    ['user not found', () => getUser.mockResolvedValue(failWith(new AuthApiError('User not found', 404, 'user_not_found')))],
    ['no user, no error', () => getUser.mockResolvedValue({ data: { user: null }, error: null })],
  ])('%s → reason rejected', async (_l, arrange) => {
    arrange();
    const r = await verifyUserSession(req('/x'));
    expect(r.authenticated).toBe(false);
    expect(r.reason).toBe('rejected');
  });

  it('a missing Authorization header is a rejection, without calling Supabase', async () => {
    const r = await verifyUserSession(req('/x', null));
    expect(r.reason).toBe('rejected');
    expect(getUser).not.toHaveBeenCalled();
  });
});

describe.each([
  ['/api/auth/mi-session', miSession],
  ['/api/auth/mindy-session', mindySession],
])('%s — 503 on outage, 401 on rejection', (path, POST) => {
  it('Supabase unreachable → 503 { error: auth_unavailable, retryable: true }, no token', async () => {
    getUser.mockResolvedValue(failWith(new AuthRetryableFetchError('fetch failed', 0)));
    const res = await POST(req(path));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, error: 'auth_unavailable', retryable: true });
    expect(body.sessionToken).toBeUndefined();
  });

  it('getUser throwing → 503 (not 500, not 401)', async () => {
    getUser.mockRejectedValue(new TypeError('fetch failed'));
    expect((await POST(req(path))).status).toBe(503);
  });

  it('invalid token → 401, no token', async () => {
    getUser.mockResolvedValue(failWith(new AuthApiError('invalid JWT', 403, 'bad_jwt')));
    const res = await POST(req(path));
    expect(res.status).toBe(401);
    expect((await res.json()).sessionToken).toBeUndefined();
  });

  it('valid token → 200 with a session token (unchanged)', async () => {
    getUser.mockResolvedValue(okUser);
    const res = await POST(req(path));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.email).toBe('person@example.test');
    expect(typeof body.sessionToken).toBe('string');
  });
});

describe('/api/auth/mindy-complete-signup', () => {
  it('Supabase unreachable → 503, invalid → 401', async () => {
    getUser.mockResolvedValue(failWith(new AuthRetryableFetchError('down', 503)));
    expect((await completeSignup(req('/api/auth/mindy-complete-signup'))).status).toBe(503);
    getUser.mockResolvedValue(failWith(new AuthApiError('invalid JWT', 403, 'bad_jwt')));
    expect((await completeSignup(req('/api/auth/mindy-complete-signup'))).status).toBe(401);
  });
});
