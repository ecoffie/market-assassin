/**
 * Mindy's stored Supabase session, read and cleared straight from storage, with no token refresh.
 *
 * Scoped to MINDY's project: supabase-js keys its session `sb-<project ref>-auth-token`, the ref being the first label
 * of NEXT_PUBLIC_SUPABASE_URL's host (the same derivation supabase-js uses). Another Supabase project in this browser
 * (Action Planner) is never read or cleared (Codex on #3059).
 */
type Store = Pick<Storage, 'getItem' | 'removeItem'>;

/** Mindy's session storage key, or null when the project URL is not configured. */
export function mindySupabaseStorageKey(url: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL): string | null {
  if (!url) return null;
  try { return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`; } catch { return null; }
}

const browserStore = (): Store | null => (typeof window !== 'undefined' ? window.localStorage : null);

/**
 * The account of Mindy's STORED Supabase session ([] when none). During a refresh outage getSession() returns no
 * session while keeping the stored one, so /app reads the account here before trusting a cached Mindy credential.
 */
export function storedSupabaseSessionEmails(storage: Store | null = browserStore(), key: string | null = mindySupabaseStorageKey()): string[] {
  if (!storage || !key) return [];
  try {
    const v = JSON.parse(storage.getItem(key) || 'null') as { user?: { email?: unknown }; currentSession?: { user?: { email?: unknown } } } | null;
    const email = v?.user?.email ?? v?.currentSession?.user?.email;
    return typeof email === 'string' && email.trim() ? [email.toLowerCase().trim()] : [];
  } catch {
    return [];
  }
}

/**
 * Removes Mindy's stored Supabase session locally. supabase-js's signOut() returns BEFORE removing it when its own
 * token refresh fails (an expired token during a 500/429), which left a "signed out" user signed in on a shared
 * computer. Sign-out calls this after signOut(), whatever the network did.
 */
export function clearStoredSupabaseSession(storage: Store | null = browserStore(), key: string | null = mindySupabaseStorageKey()): void {
  if (!storage || !key) return;
  for (const k of [key, `${key}-code-verifier`, `${key}-user`]) {
    try { storage.removeItem(k); } catch { /* storage unavailable */ }
  }
}
