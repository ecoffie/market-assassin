import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { withOpaqueKeyFetch } from './api-key-headers.mjs';
import { clearStoredSupabaseSession, plannerSupabaseStorageKey } from './stored-session';
import { withRefreshOutageGuard } from './refresh-outage-fetch';
import { resolveFallbackAuth } from './storage-auth-lock';

// Separate Supabase client for the Action Planner
// Uses its own Supabase project to keep planner data isolated
const plannerUrl = process.env.NEXT_PUBLIC_PLANNER_SUPABASE_URL;
const plannerAnonKey = process.env.NEXT_PUBLIC_PLANNER_SUPABASE_ANON_KEY;

let plannerInstance: SupabaseClient | null = null;

export function getPlannerSupabase(): SupabaseClient | null {
  // Fall back to the main Supabase client env vars if planner-specific ones aren't set
  const url = plannerUrl || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = plannerAnonKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !key) {
    if (typeof window !== 'undefined') {
      console.warn('Planner Supabase environment variables are not set.');
    }
    return null;
  }

  if (!plannerInstance) {
    const fallbackAuth = resolveFallbackAuth();
    const baseFetch = withOpaqueKeyFetch(key);
    const guardedFetch = fallbackAuth
      ? fallbackAuth.wrapFetch(withRefreshOutageGuard(fallbackAuth.wrapFetch(baseFetch)))
      : withRefreshOutageGuard(baseFetch);
    plannerInstance = createClient(url, key, {
      ...(fallbackAuth ? { auth: { lock: fallbackAuth.lock, storage: fallbackAuth.storage } } : {}),
      global: { fetch: guardedFetch },
    });
  }

  return plannerInstance;
}

const localSignOutListeners = new Set<() => void>();

/** Subscribe to forced local Planner sign-outs (e.g. when Supabase signOut() fails during an outage; #3082). */
export function onPlannerLocalSignOut(listener: () => void): () => void {
  localSignOutListeners.add(listener);
  return () => { localSignOutListeners.delete(listener); };
}

/**
 * Sign out ONLY Action Planner's Supabase session and clear ONLY Planner's storage key.
 * Never touches Mindy's Supabase session or mi_beta_* credentials when Planner uses its own project (#3082).
 * Always clears Planner's local storage and notifies mounted AuthProvider listeners even if signOut() fails.
 */
export async function signOutPlanner(): Promise<{ success: boolean; error?: string }> {
  const supabase = getPlannerSupabase();
  const plannerKey = plannerSupabaseStorageKey();

  if (!supabase) {
    clearStoredSupabaseSession(undefined, plannerKey);
    for (const cb of localSignOutListeners) { try { cb(); } catch { /* ignore */ } }
    return { success: false, error: 'Planner Supabase not configured' };
  }

  try {
    const { error } = await supabase.auth.signOut();
    if (error) {
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  } finally {
    clearStoredSupabaseSession(undefined, plannerKey);
    for (const cb of localSignOutListeners) { try { cb(); } catch { /* ignore */ } }
  }
}

/**
 * Admin client for the planner Supabase project (server-side only).
 * Uses the service role key to bypass RLS — needed for listing users
 * and querying across all accounts (e.g., weekly digest cron).
 */
let plannerAdminInstance: SupabaseClient | null = null;

export function getPlannerSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_PLANNER_SUPABASE_URL;
  const serviceKey = process.env.PLANNER_SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) return null;

  if (!plannerAdminInstance) {
    plannerAdminInstance = createClient(url, serviceKey, {
      global: { fetch: withOpaqueKeyFetch(serviceKey) },
    });
  }

  return plannerAdminInstance;
}
