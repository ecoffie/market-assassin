import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { withOpaqueKeyFetch } from './api-key-headers.mjs';
import { withRefreshOutageGuard } from './refresh-outage-fetch';
import { resolveFallbackAuth } from './storage-auth-lock';

// Supabase client configuration
// These should be set in your environment variables
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let supabaseInstance: SupabaseClient | null = null;

// Create a single supabase client for interacting with your database
// Uses lazy initialization to avoid errors during build when env vars aren't set
export function getSupabase(): SupabaseClient | null {
  if (!supabaseUrl || !supabaseAnonKey) {
    if (typeof window !== 'undefined') {
      console.warn('Supabase environment variables are not set. Please configure NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY');
    }
    return null;
  }

  if (!supabaseInstance) {
    // Single auth storage key per browser context. A second createClient() here
    // (the old `supabase` export below) spawned a 2nd GoTrueClient on the SAME
    // localStorage key → "Multiple GoTrueClient instances detected" → the two
    // clients fought over the session token, so a save could send a stale/invalid
    // token and 401 even right after sign-in (Eric QC 2026-06-16: profile wouldn't
    // save). One instance only.
    // withRefreshOutageGuard: a 5xx/429/408 on the SDK's own token refresh must not delete the
    // stored session (supabase-js does that for any non-retryable refresh error). See the module.
    const fallbackAuth = resolveFallbackAuth();
    // Wrap both outside (aborts Retry-After sleep immediately on lease expiry) and inside
    // (re-checks lease right before dispatching the network request after any Retry-After delay).
    const baseFetch = withOpaqueKeyFetch(supabaseAnonKey);
    const guardedFetch = fallbackAuth
      ? fallbackAuth.wrapFetch(withRefreshOutageGuard(fallbackAuth.wrapFetch(baseFetch)))
      : withRefreshOutageGuard(baseFetch);
    supabaseInstance = createClient(supabaseUrl, supabaseAnonKey, {
      ...(fallbackAuth ? { auth: { lock: fallbackAuth.lock, storage: fallbackAuth.storage } } : {}),
      global: { fetch: guardedFetch },
    });
  }

  return supabaseInstance;
}

// For backward compatibility — REUSES the single instance (no 2nd GoTrueClient).
export const supabase = getSupabase();


