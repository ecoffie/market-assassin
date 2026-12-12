/**
 * Mindy's stored Supabase session, read and cleared straight from storage, with no token refresh.
 *
 * Scoped per Supabase project: supabase-js keys its session `sb-<project ref>-auth-token`, the ref being the first
 * label of the project URL's host (the same derivation supabase-js uses). Mindy and Action Planner use separate
 * projects, so clearing one project's session never reads or clears the other (#3059, #3082).
 */
type Store = Pick<Storage, 'getItem' | 'removeItem'>;

/** Derive supabase-js's default storage key (`sb-<ref>-auth-token`) for any Supabase project URL. */
export function supabaseStorageKeyForUrl(url: string | undefined): string | null {
  if (!url) return null;
  try { return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`; } catch { return null; }
}

/** Mindy's session storage key, or null when the project URL is not configured. */
export function mindySupabaseStorageKey(url: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL): string | null {
  return supabaseStorageKeyForUrl(url);
}

/**
 * Action Planner's session storage key. Uses NEXT_PUBLIC_PLANNER_SUPABASE_URL when configured,
 * matching getPlannerSupabase() (planner-client.ts), falling back to NEXT_PUBLIC_SUPABASE_URL only
 * when no separate Planner project is configured.
 */
export function plannerSupabaseStorageKey(
  plannerUrl: string | null | undefined = process.env.NEXT_PUBLIC_PLANNER_SUPABASE_URL,
  fallbackUrl: string | null | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  return supabaseStorageKeyForUrl((plannerUrl ?? undefined) || (fallbackUrl ?? undefined));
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
 * Removes a stored Supabase session locally. supabase-js's signOut() returns BEFORE removing it when its own
 * token refresh fails (an expired token during a 500/429), which left a "signed out" user signed in on a shared
 * computer. Sign-out calls this after signOut(), whatever the network did.
 */
export function clearStoredSupabaseSession(storage: Store | null = browserStore(), key: string | null = mindySupabaseStorageKey()): void {
  if (!storage || !key) return;
  for (const k of [key, `${key}-code-verifier`, `${key}-user`]) {
    try { storage.removeItem(k); } catch { /* storage unavailable */ }
  }
}
