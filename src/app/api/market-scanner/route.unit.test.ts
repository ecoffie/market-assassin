/** A scan spends the shared SAM.gov key: without a Mindy session or the admin password, nothing may leave the server. */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const limits = vi.hoisted(() => ({ user: vi.fn(), admin: vi.fn() }));
vi.mock('@/lib/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/rate-limit')>()), checkRateLimit: limits.user, checkAdminRateLimit: limits.admin,
}));

import { GET } from './route';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';

const result = (allowed: boolean) => ({ allowed, remaining: 0, limit: 10, resetAt: 0 });
const scan = (headers: Record<string, string> = {}, qs = 'naics=541512&state=FL') => GET(new NextRequest(`https://x.test/api/market-scanner?${qs}`, { headers }));
const network = vi.fn(async () => { throw new Error('network is off in this test'); });

beforeEach(() => {
  vi.clearAllMocks();
  limits.user.mockResolvedValue(result(true)); limits.admin.mockResolvedValue(result(true));
  vi.stubGlobal('fetch', network);
  vi.stubEnv('ADMIN_PASSWORD', 'right'); vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('/api/market-scanner needs a sign-in', () => {
  it('refuses a missing, forged or expired session, and a typed-in email, before any network call', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 400 * 86_400_000 });
    const expired = createMIAuthSessionToken('user@example.com');
    vi.useRealTimers();
    const good = createMIAuthSessionToken('user@example.com');
    const forged = `${Buffer.from(JSON.stringify({ email: 'user@example.com', exp: Date.now() + 1e9 })).toString('base64url')}.${good.split('.')[1]}`;
    expect((await scan()).status).toBe(401);
    expect((await scan({}, 'naics=541512&email=user@example.com')).status).toBe(401);
    expect((await scan({ 'x-mi-auth-token': forged })).status).toBe(401);
    expect((await scan({ 'x-mi-auth-token': expired })).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
  });
  it('refuses a wrong admin password, even with a good session beside it', async () => {
    expect((await scan({ 'x-admin-password': 'wrong', 'x-mi-auth-token': createMIAuthSessionToken('user@example.com') })).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
  });
  it('limits each account, and admin password attempts, before any network call', async () => {
    limits.user.mockResolvedValue(result(false)); limits.admin.mockResolvedValue(result(false));
    expect((await scan({ 'x-mi-auth-token': createMIAuthSessionToken('User@Example.com') })).status).toBe(429);
    expect(limits.user).toHaveBeenCalledWith('market-scanner:user@example.com', 10, 60);
    expect((await scan({ 'x-admin-password': 'right' })).status).toBe(429);
    expect(network).not.toHaveBeenCalled();
  });
  it('lets a session or the admin password through to the normal checks', async () => {
    for (const h of [{ 'x-mi-auth-token': createMIAuthSessionToken('user@example.com') }, { 'x-admin-password': 'right' }]) {
      const res = await scan(h as Record<string, string>, '');
      expect([res.status, (await res.json()).error]).toEqual([400, 'naics parameter is required']);
    }
  });
});
