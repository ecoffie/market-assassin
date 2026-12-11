import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';

const updates: Array<{ payload: Record<string, unknown>; filters: Record<string, unknown> }> = [];
const upserts: Array<Record<string, unknown>> = [];

const { acquirePushTokenLease } = vi.hoisted(() => ({
  acquirePushTokenLease: vi.fn<() => Promise<(() => Promise<void>) | null>>(),
}));
vi.mock('@/lib/push/token-lease', () => ({ acquirePushTokenLease }));

vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => {
        upserts.push(row);
        return { error: null };
      },
      update: (payload: Record<string, unknown>) => {
        const filters: Record<string, unknown> = {};
        const q = {
          eq: (col: string, val: unknown) => { filters[col] = val; return q; },
          then: (resolve: (v: unknown) => void) => {
            updates.push({ payload, filters });
            return resolve({ error: null });
          },
        };
        return q;
      },
    }),
  }),
}));

const { POST, DELETE } = await import('./route');
const DEVICE_TOKEN = 'apns-device-token-1234567890abcdef';

beforeEach(() => {
  updates.length = 0;
  upserts.length = 0;
  acquirePushTokenLease.mockReset().mockResolvedValue(async () => {});
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-signing-secret-for-push-revoke-123456');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('/api/app/push-token device-scoped revocation token', () => {
  it('POST mints a revokeToken that authorizes DELETE without session credentials after sign-out/restart', async () => {
    const session = createMIAuthSessionToken('alice@example.com');
    const postRes = await POST(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-email': 'alice@example.com', 'x-mi-auth-token': session },
      body: JSON.stringify({ email: 'alice@example.com', token: DEVICE_TOKEN, platform: 'ios' }),
    }));
    expect(postRes.status).toBe(200);
    const postBody = await postRes.json() as { success: boolean; revokeToken?: string };
    expect(postBody.success).toBe(true);
    expect(typeof postBody.revokeToken).toBe('string');
    expect(postBody.revokeToken!.length).toBeGreaterThan(20);

    // Retry DELETE with ZERO session headers (signed-out device after restart) using only revokeToken.
    const delRes = await DELETE(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', token: DEVICE_TOKEN, revokeToken: postBody.revokeToken }),
    }));
    expect(delRes.status).toBe(200);
    expect(updates).toHaveLength(1);
    expect(updates[0].filters).toEqual({ token: DEVICE_TOKEN, user_email: 'alice@example.com' });
    expect(updates[0].payload.disabled_reason).toBe('user_unregistered');
  });

  it('returns a retryable response without changing the token during a dispatch lease', async () => {
    acquirePushTokenLease.mockResolvedValueOnce(null);
    const session = createMIAuthSessionToken('alice@example.com');
    const request = new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'x-user-email': 'alice@example.com', 'x-mi-auth-token': session },
      body: JSON.stringify({ email: 'alice@example.com', token: DEVICE_TOKEN }),
    });
    expect((await DELETE(request)).status).toBe(503);
    expect(updates).toHaveLength(0);
  });

  it('rejects tampered, wrong-email, or wrong-token revokeTokens (fail closed, zero IDOR)', async () => {
    const session = createMIAuthSessionToken('alice@example.com');
    const postRes = await POST(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-email': 'alice@example.com', 'x-mi-auth-token': session },
      body: JSON.stringify({ email: 'alice@example.com', token: DEVICE_TOKEN, platform: 'ios' }),
    }));
    const { revokeToken } = await postRes.json() as { revokeToken: string };

    // Wrong email (IDOR attempt against bob@example.com)
    const wrongEmail = await DELETE(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com', token: DEVICE_TOKEN, revokeToken }),
    }));
    expect(wrongEmail.status).toBe(401);

    // Wrong device token
    const wrongToken = await DELETE(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', token: 'other-device-token-1234567890abcdef', revokeToken }),
    }));
    expect(wrongToken.status).toBe(401);

    // Tampered token
    const tampered = await DELETE(new NextRequest('https://getmindy.ai/api/app/push-token', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', token: DEVICE_TOKEN, revokeToken: `${revokeToken}x` }),
    }));
    expect(tampered.status).toBe(401);
    expect(updates).toHaveLength(0);
  });
});
