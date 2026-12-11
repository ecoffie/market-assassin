/**
 * Native push registration lifecycle regressions (Reviewer B on #1916):
 * - Sign-in registers the device token for the authenticated account.
 * - Sign-out clears the cached registration marker and sends DELETE /api/app/push-token
 *   for the former account (even if localStorage auth tokens were already cleared).
 * - Opt-out (permission revoked) disables the binding and clears the cached marker.
 * - Re-sign-in as the same account is NEVER suppressed by a stale cached marker.
 * - Account switch (A -> B) disables A's binding, clears the marker, and registers B.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  NativePushLifecycle,
  PUSH_PENDING_REVOCATIONS_KEY,
  PUSH_REGISTERED_KEY,
  readPendingPushRevocations,
  readStoredPushBinding,
  unregisterStoredNativePush,
  type PushStorageLike,
} from './push-lifecycle';

function makeStorage(): PushStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

const TOKEN = 'apns-device-token-1234567890abcdef';

describe('NativePushLifecycle (sign-in, sign-out, opt-out, account switch)', () => {
  it('sign-in registers, sign-out deletes previous binding and clears marker, and re-sign-in re-registers', async () => {
    const storage = makeStorage();
    const calls: Array<{ method: string; body: Record<string, unknown>; authHeader: string | null }> = [];
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        method: String(init?.method || 'GET'),
        body: JSON.parse(String(init?.body || '{}')),
        authHeader: headers.get('x-mi-auth-token'),
      });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as unknown as typeof fetch;

    let currentTokenHeader: string | null = 'mi-token-alice';
    let permState = 'granted';
    const plugin = {
      checkPermissions: vi.fn(async () => ({ receive: permState })),
      requestPermissions: vi.fn(async () => ({ receive: permState })),
      register: vi.fn(async () => {}),
    };

    const lc = new NativePushLifecycle({
      platform: 'ios',
      storage,
      fetchFn,
      getHeaders: (email) => ({
        'Content-Type': 'application/json',
        'x-user-email': email,
        ...(currentTokenHeader ? { 'x-mi-auth-token': currentTokenHeader } : {}),
      }),
      plugin,
    });

    // 1. Alice signs in and OS returns device token.
    await lc.syncAccount('alice@example.com');
    await lc.onDeviceToken(TOKEN);
    expect(calls).toEqual([
      { method: 'POST', body: { email: 'alice@example.com', token: TOKEN, platform: 'ios' }, authHeader: 'mi-token-alice' },
    ]);
    expect(readStoredPushBinding(storage)).toEqual({ email: 'alice@example.com', token: TOKEN });

    // 2. Alice signs out (even after localStorage auth token has already been wiped!).
    currentTokenHeader = null;
    await lc.syncAccount(null);
    expect(storage.getItem(PUSH_REGISTERED_KEY)).toBeNull();
    expect(calls[1]).toEqual({
      method: 'DELETE',
      body: { email: 'alice@example.com', token: TOKEN },
      authHeader: 'mi-token-alice', // captured before sign-out wiped localStorage
    });

    // 3. Alice signs back in later: cached marker was cleared so POST is NOT suppressed.
    currentTokenHeader = 'mi-token-alice-2';
    await lc.syncAccount('alice@example.com');
    expect(calls[2]).toEqual({
      method: 'POST',
      body: { email: 'alice@example.com', token: TOKEN, platform: 'ios' },
      authHeader: 'mi-token-alice-2',
    });

    // 4. Alice opts out of notifications in OS settings: binding is disabled and marker cleared.
    permState = 'denied';
    await lc.syncAccount('alice@example.com');
    expect(storage.getItem(PUSH_REGISTERED_KEY)).toBeNull();
    expect(calls[3]).toEqual({
      method: 'DELETE',
      body: { email: 'alice@example.com', token: TOKEN },
      authHeader: 'mi-token-alice-2',
    });
  });

  it('switching accounts on a shared device disables the previous account before registering the new account', async () => {
    const storage = makeStorage();
    const calls: Array<{ method: string; body: Record<string, unknown>; authHeader: string | null }> = [];
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        method: String(init?.method || 'GET'),
        body: JSON.parse(String(init?.body || '{}')),
        authHeader: headers.get('x-mi-auth-token'),
      });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const tokensByEmail: Record<string, string> = {
      'alice@example.com': 'mi-token-alice',
      'bob@example.com': 'mi-token-bob',
    };
    const plugin = {
      checkPermissions: vi.fn(async () => ({ receive: 'granted' })),
      requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
      register: vi.fn(async () => {}),
    };

    const lc = new NativePushLifecycle({
      platform: 'android',
      storage,
      fetchFn,
      getHeaders: (email) => ({
        'Content-Type': 'application/json',
        'x-user-email': email,
        'x-mi-auth-token': tokensByEmail[email] ?? '',
      }),
      plugin,
    });

    await lc.syncAccount('alice@example.com');
    await lc.onDeviceToken(TOKEN);
    await lc.syncAccount('bob@example.com');

    expect(calls).toEqual([
      { method: 'POST', body: { email: 'alice@example.com', token: TOKEN, platform: 'android' }, authHeader: 'mi-token-alice' },
      { method: 'DELETE', body: { email: 'alice@example.com', token: TOKEN }, authHeader: 'mi-token-alice' },
      { method: 'POST', body: { email: 'bob@example.com', token: TOKEN, platform: 'android' }, authHeader: 'mi-token-bob' },
    ]);
    expect(readStoredPushBinding(storage)).toEqual({ email: 'bob@example.com', token: TOKEN });
  });

  it('unregisterStoredNativePush clears legacy/JSON markers and sends DELETE before sign-out clears tokens', async () => {
    const storage = makeStorage();
    storage.setItem(PUSH_REGISTERED_KEY, `alice@example.com|${TOKEN}`);
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch;

    const ok = await unregisterStoredNativePush({
      storage,
      fetchFn,
      getHeaders: (email) => ({ 'Content-Type': 'application/json', 'x-user-email': email, 'x-mi-auth-token': 'mi-alice' }),
    });
    expect(ok).toBe(true);
    expect(storage.getItem(PUSH_REGISTERED_KEY)).toBeNull();
    expect(fetchFn).toHaveBeenCalledWith(
      '/api/app/push-token',
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({ email: 'alice@example.com', token: TOKEN }),
      }),
    );
  });

  it('a sign-out arriving while checkPermissions is in flight prevents stale registration', async () => {
    const storage = makeStorage();
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch;
    let resolvePerm!: (v: { receive: string }) => void;
    let markPermEntered!: () => void;
    const permEntered = new Promise<void>((r) => { markPermEntered = r; });
    const plugin = {
      checkPermissions: vi.fn(() => {
        markPermEntered();
        return new Promise<{ receive: string }>((r) => { resolvePerm = r; });
      }),
      requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
      register: vi.fn(async () => {}),
    };
    const lc = new NativePushLifecycle({
      platform: 'ios',
      storage,
      fetchFn,
      getHeaders: (email) => ({ 'Content-Type': 'application/json', 'x-user-email': email, 'x-mi-auth-token': 'mi-alice' }),
      plugin,
    });

    const signInPromise = lc.syncAccount('alice@example.com');
    await permEntered;
    await lc.syncAccount(null);
    resolvePerm({ receive: 'granted' });
    await signInPromise;

    expect(plugin.register).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(readStoredPushBinding(storage)).toBeNull();
  });

  it('sign-out waits for an in-flight registration POST before sending DELETE so POST cannot recreate the binding', async () => {
    const storage = makeStorage();
    const order: string[] = [];
    let resolvePost!: (r: Response) => void;
    const fetchFn = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const method = String(init?.method || 'GET');
      order.push(`${method}:start`);
      if (method === 'POST') {
        return new Promise<Response>((r) => { resolvePost = r; }).then((res) => {
          order.push('POST:end');
          return res;
        });
      }
      order.push(`${method}:end`);
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    }) as unknown as typeof fetch;

    const plugin = {
      checkPermissions: vi.fn(async () => ({ receive: 'granted' })),
      requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
      register: vi.fn(async () => {}),
    };
    const lc = new NativePushLifecycle({
      platform: 'ios',
      storage,
      fetchFn,
      getHeaders: (email) => ({ 'Content-Type': 'application/json', 'x-user-email': email, 'x-mi-auth-token': 'mi-alice' }),
      plugin,
    });

    await lc.syncAccount('alice@example.com');
    const postPromise = lc.onDeviceToken(TOKEN);
    const signOutPromise = lc.syncAccount(null);

    // DELETE must not fire while POST is still in flight.
    await Promise.resolve();
    expect(order).toEqual(['POST:start']);

    resolvePost(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await Promise.all([postPromise, signOutPromise]);

    expect(order).toEqual(['POST:start', 'POST:end', 'DELETE:start', 'DELETE:end']);
    expect(readStoredPushBinding(storage)).toBeNull();
  });

  // Reviewer B on #1916 (@0441616f) item 1: failed DELETE on sign-out must retain a retryable
  // revocation that survives local credential clearing and full app restart.
  it('retains a retryable revocation with revokeToken across failed DELETE, credential wipe, and full app restart', async () => {
    const storage = makeStorage();
    let activeMiToken: string | null = 'mi-token-alice';
    let serverOffline = false;
    const deletes: Array<{ body: Record<string, unknown>; authHeader: string | null }> = [];

    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const method = String(init?.method || 'GET');
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      if (method === 'POST') {
        return new Response(JSON.stringify({ success: true, revokeToken: 'hmac-revoke-proof-alice' }), { status: 200 });
      }
      deletes.push({ body, authHeader: headers.get('x-mi-auth-token') });
      if (serverOffline) {
        return new Response(JSON.stringify({ success: false, error: 'offline' }), { status: 503 });
      }
      // After restart, local MI session credentials are gone: DELETE must succeed via revokeToken alone.
      const ok = body.revokeToken === 'hmac-revoke-proof-alice' && body.email === 'alice@example.com' && body.token === TOKEN;
      return new Response(JSON.stringify({ success: ok }), { status: ok ? 200 : 401 });
    }) as unknown as typeof fetch;

    const makePlugin = () => ({
      checkPermissions: vi.fn(async () => ({ receive: 'granted' })),
      requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
      register: vi.fn(async () => {}),
    });

    const getHeaders = (email: string) => ({
      'Content-Type': 'application/json',
      'x-user-email': email,
      ...(activeMiToken ? { 'x-mi-auth-token': activeMiToken } : {}),
    });

    // Session 1: Alice signs in and registers device; server mints revokeToken.
    const lc1 = new NativePushLifecycle({ platform: 'ios', storage, fetchFn, getHeaders, plugin: makePlugin() });
    await lc1.syncAccount('alice@example.com');
    await lc1.onDeviceToken(TOKEN);
    expect(readStoredPushBinding(storage)).toEqual({
      email: 'alice@example.com',
      token: TOKEN,
      revokeToken: 'hmac-revoke-proof-alice',
    });

    // Device goes offline; Alice signs out and all local MI session credentials are wiped.
    serverOffline = true;
    const signedOutOk = await unregisterStoredNativePush({ storage, fetchFn, getHeaders });
    activeMiToken = null;
    await lc1.syncAccount(null);

    expect(signedOutOk).toBe(false);
    // Active registration marker is cleared (never suppresses future sign-in),
    // while durable pending revocation (with revokeToken) survives credential clearing!
    expect(readStoredPushBinding(storage)).toBeNull();
    expect(storage.getItem(PUSH_PENDING_REVOCATIONS_KEY)).not.toBeNull();
    expect(readPendingPushRevocations(storage)).toEqual([
      { email: 'alice@example.com', token: TOKEN, revokeToken: 'hmac-revoke-proof-alice' },
    ]);

    // Full app restart while still signed out (brand-new NativePushLifecycle, zero MI credentials).
    serverOffline = false;
    deletes.length = 0;
    const lc2 = new NativePushLifecycle({ platform: 'ios', storage, fetchFn, getHeaders, plugin: makePlugin() });
    await lc2.syncAccount(null);

    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toEqual({
      body: { email: 'alice@example.com', token: TOKEN, revokeToken: 'hmac-revoke-proof-alice' },
      authHeader: null,
    });
    expect(readPendingPushRevocations(storage)).toEqual([]);
    expect(storage.getItem(PUSH_PENDING_REVOCATIONS_KEY)).toBeNull();
  });
});
