/**
 * Native-app OAuth uses PKCE, so only a ONE-TIME CODE ever crosses the custom URL scheme.
 *
 * Why: the app's sign-in finishes in the system browser and is handed back through
 * `ai.getmindy.app://auth`. Any app can register a custom scheme, so whatever crosses it must be
 * useless to an interceptor. With PKCE the browser only carries `code`; redeeming it needs the
 * code_verifier, which is written here — inside the app's own WebView storage — before the browser
 * opens, and never leaves it. Session tokens never appear in a URL.
 *
 * This is a SEPARATE client (own storageKey) so the website's main client keeps its existing flow.
 * Its storage keeps ONLY the code verifier; the session it receives is copied into the main client
 * (getSupabase().auth.setSession) and never stored under this key, so there is still exactly one
 * stored session per browser.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '@/lib/supabase/client';

export const NATIVE_OAUTH_STORAGE_KEY = 'mindy-native-oauth';

/** localStorage adapter that persists only the PKCE code verifier, nothing else. */
export const verifierOnlyStorage = {
  getItem(key: string): string | null {
    try { return key.endsWith('-code-verifier') ? window.localStorage.getItem(key) : null; } catch { return null; }
  },
  setItem(key: string, value: string): void {
    if (!key.endsWith('-code-verifier')) return;
    try { window.localStorage.setItem(key, value); } catch { /* storage blocked */ }
  },
  removeItem(key: string): void {
    try { window.localStorage.removeItem(key); } catch { /* storage blocked */ }
  },
};

let client: SupabaseClient | null = null;

export function getNativeOAuthClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  if (!client) {
    client = createClient(url, anon, {
      auth: {
        flowType: 'pkce',
        storageKey: NATIVE_OAUTH_STORAGE_KEY,
        storage: verifierOnlyStorage,
        persistSession: true, // required for the verifier to use `storage`; the adapter drops the session
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return client;
}

/** A Supabase PKCE auth code. Anything else is rejected before it reaches the network. */
export function isAuthCode(code: string | null | undefined): code is string {
  return typeof code === 'string' && /^[A-Za-z0-9-]{8,128}$/.test(code);
}

/**
 * Redeem the one-time code (with the verifier stored in this WebView) and sign the main client in.
 * Returns false on any failure; the caller routes the user back to sign-in.
 */
export async function completeNativeOAuth(code: string): Promise<boolean> {
  if (!isAuthCode(code)) return false;
  const pkce = getNativeOAuthClient();
  const main = getSupabase();
  if (!pkce || !main) return false;
  try {
    const { data, error } = await pkce.auth.exchangeCodeForSession(code);
    if (error || !data.session) {
      console.error('[native-oauth] code exchange failed', error?.message);
      return false;
    }
    const { error: setErr } = await main.auth.setSession({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
    if (setErr) {
      console.error('[native-oauth] could not store session', setErr.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[native-oauth] exchange threw', err);
    return false;
  } finally {
    verifierOnlyStorage.removeItem(`${NATIVE_OAUTH_STORAGE_KEY}-code-verifier`);
  }
}
