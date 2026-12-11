import { describe, it, expect, vi, beforeEach } from 'vitest';

const exchange = vi.fn();
const setSession = vi.fn();
const pkceClient = { auth: { exchangeCodeForSession: exchange } };
const mainClient = { auth: { setSession } };
const createClient = vi.fn(() => pkceClient);

vi.mock('@supabase/supabase-js', () => ({ createClient: (...a: unknown[]) => createClient(...(a as [])) }));
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => mainClient }));

function fakeLocalStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    keys: () => [...m.keys()],
  };
}

describe('native PKCE OAuth', () => {
  let ls: ReturnType<typeof fakeLocalStorage>;
  beforeEach(() => {
    vi.resetModules();
    exchange.mockReset(); setSession.mockReset(); createClient.mockClear();
    ls = fakeLocalStorage();
    vi.stubGlobal('window', { localStorage: ls });
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  });

  it('uses a PKCE client on its own storage key', async () => {
    const m = await import('./oauth-pkce');
    m.getNativeOAuthClient();
    const opts = (createClient.mock.calls[0] as unknown[])[2] as { auth: Record<string, unknown> };
    expect(opts.auth.flowType).toBe('pkce');
    expect(opts.auth.storageKey).toBe('mindy-native-oauth');
    expect(opts.auth.detectSessionInUrl).toBe(false);
  });

  it('its storage keeps only the code verifier, never a session', async () => {
    const { verifierOnlyStorage } = await import('./oauth-pkce');
    verifierOnlyStorage.setItem('mindy-native-oauth', '{"access_token":"secret"}');
    verifierOnlyStorage.setItem('mindy-native-oauth-code-verifier', 'v');
    expect(ls.keys()).toEqual(['mindy-native-oauth-code-verifier']);
    expect(verifierOnlyStorage.getItem('mindy-native-oauth')).toBeNull();
  });

  it('redeems the code, signs the main client in, and clears the verifier', async () => {
    const m = await import('./oauth-pkce');
    ls.setItem('mindy-native-oauth-code-verifier', 'v');
    exchange.mockResolvedValue({ data: { session: { access_token: 'a', refresh_token: 'r' } }, error: null });
    setSession.mockResolvedValue({ error: null });
    expect(await m.completeNativeOAuth('abc12345-6789')).toBe(true);
    expect(exchange).toHaveBeenCalledWith('abc12345-6789');
    expect(setSession).toHaveBeenCalledWith({ access_token: 'a', refresh_token: 'r' });
    expect(ls.keys()).toEqual([]);
  });

  it('a failed exchange signs nobody in', async () => {
    const m = await import('./oauth-pkce');
    exchange.mockResolvedValue({ data: { session: null }, error: { message: 'invalid grant' } });
    expect(await m.completeNativeOAuth('abc12345-6789')).toBe(false);
    expect(setSession).not.toHaveBeenCalled();
  });

  it('rejects anything that is not a code before touching the network', async () => {
    const m = await import('./oauth-pkce');
    for (const bad of ['', 'short', 'a.b.c-token', 'x'.repeat(200), 'abc 12345']) {
      expect(await m.completeNativeOAuth(bad)).toBe(false);
    }
    expect(exchange).not.toHaveBeenCalled();
  });
});
