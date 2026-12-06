import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { clearStoredSupabaseSession, plannerSupabaseStorageKey } from './stored-session';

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
    plannerInstance = createClient(url, key);
  }

  return plannerInstance;
}

/**
 * Sign out ONLY Action Planner's Supabase session and clear ONLY Planner's storage key.
 * Never touches Mindy's Supabase session or mi_beta_* credentials when Planner uses its own project (#3082).
 */
export async function signOutPlanner(): Promise<{ success: boolean; error?: string }> {
  const supabase = getPlannerSupabase();
  const plannerKey = plannerSupabaseStorageKey();

  if (!supabase) {
    clearStoredSupabaseSession(undefined, plannerKey);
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
    plannerAdminInstance = createClient(url, serviceKey);
  }

  return plannerAdminInstance;
}
