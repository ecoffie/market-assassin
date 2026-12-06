'use client';

import { getSupabase } from './client';
import { isNativeApp, openInSystemBrowser, withNativeFlag } from '@/lib/native/platform';
import { getNativeOAuthClient } from '@/lib/native/oauth-pkce';
import { unregisterStoredNativePush } from '@/lib/native/push-lifecycle';
import { getMIApiHeaders } from '@/components/app/authHeaders';
import type { User, Session } from '@supabase/supabase-js';
import { clearStoredSupabaseSession } from './stored-session';

export interface AuthResult {
  success: boolean;
  error?: string;
  user?: User;
  session?: Session;
}

/**
 * Sign up with email and password
 */
export async function signUp(email: string, password: string): Promise<AuthResult> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return {
      success: true,
      user: data.user ?? undefined,
      session: data.session ?? undefined,
    };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Sign in with email and password
 */
export async function signIn(email: string, password: string): Promise<AuthResult> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return {
      success: true,
      user: data.user,
      session: data.session,
    };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Sign out the current user
 */
export async function signOut(): Promise<{ success: boolean; error?: string }> {
  if (typeof window !== 'undefined' && isNativeApp()) {
    await unregisterStoredNativePush({
      storage: window.localStorage,
      getHeaders: (email) => getMIApiHeaders(email, { 'Content-Type': 'application/json' }),
    });
  }

  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    const { error } = await supabase.auth.signOut();
    // Always clear the stored session locally (supabase-js skips it when its own refresh fails; Codex on #3059).
    clearStoredSupabaseSession();

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch {
    clearStoredSupabaseSession();
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Get the current user
 */
export async function getCurrentUser(): Promise<User | null> {
  const supabase = getSupabase();

  if (!supabase) {
    return null;
  }

  try {
    const { data: { user } } = await supabase.auth.getUser();
    return user;
  } catch {
    return null;
  }
}

/**
 * Get the current session
 */
export async function getSession(): Promise<Session | null> {
  const supabase = getSupabase();

  if (!supabase) {
    return null;
  }

  try {
    const { data: { session } } = await supabase.auth.getSession();
    return session;
  } catch {
    return null;
  }
}

/**
 * Reset password - sends email with reset link
 */
export async function resetPassword(email: string): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/planner/reset-password`,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Sign in with Google OAuth
 */
/**
 * ⚠️ OAuth redirectTo MUST point at /app/auth/callback, never a destination directly.
 *
 * The callback is what runs postSignupPath() — the ONE resolver that decides where an
 * account lands (safe Maps `next` wins, MCP/purchase intent route accordingly, anything
 * else goes to /welcome). These three defaults used to send users straight to
 * `/app/onboarding`, so Supabase returned them to the legacy profile builder WITHOUT ever
 * passing through the callback — bypassing the resolver at the source.
 *
 * #1365 migrated five call sites to the shared resolver and warned that fixing sites
 * separately is how they drifted; these three OAuth redirects were sites six, seven and
 * eight. /app/onboarding is explicitly a REJECTED destination under the SAFETY contract
 * (tasks/FROZEN-new-user-onboarding.md), so pointing at it here contradicted the contract.
 *
 * A caller passing an explicit redirectTo still wins — the callback forwards its params.
 */
export async function signInWithGoogle(redirectTo?: string): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    // Inside the Mindy iOS/Android app, Google refuses WebView sign-in, so the
    // provider page opens in the system browser and /app/auth/callback?native=1
    // deep-links a one-time PKCE code back into the app (src/lib/native/).
    const native = isNativeApp();
    const baseRedirect = redirectTo || `${window.location.origin}/app/auth/callback`;
    // In the app, the PKCE client (src/lib/native/oauth-pkce.ts) so only a one-time code is handed back.
    // Fail closed if the native PKCE client is unavailable — never fall back to the implicit-flow main client.
    const oauthClient = native ? getNativeOAuthClient() : supabase;
    if (!oauthClient) {
      return { success: false, error: 'Supabase not configured' };
    }
    const { data, error } = await oauthClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: native ? withNativeFlag(baseRedirect) : baseRedirect,
        skipBrowserRedirect: native,
        queryParams: {
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    });

    if (error) {
      return { success: false, error: error.message };
    }

    if (native && data?.url) {
      await openInSystemBrowser(data.url);
    }

    return { success: true };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Sign in with Microsoft/Azure OAuth
 */
export async function signInWithMicrosoft(redirectTo?: string): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    // Inside the Mindy iOS/Android app, Google refuses WebView sign-in, so the
    // provider page opens in the system browser and /app/auth/callback?native=1
    // deep-links a one-time PKCE code back into the app (src/lib/native/).
    const native = isNativeApp();
    const baseRedirect = redirectTo || `${window.location.origin}/app/auth/callback`;
    // In the app, the PKCE client (src/lib/native/oauth-pkce.ts) so only a one-time code is handed back.
    // Fail closed if the native PKCE client is unavailable — never fall back to the implicit-flow main client.
    const oauthClient = native ? getNativeOAuthClient() : supabase;
    if (!oauthClient) {
      return { success: false, error: 'Supabase not configured' };
    }
    const { data, error } = await oauthClient.auth.signInWithOAuth({
      provider: 'azure',
      options: {
        redirectTo: native ? withNativeFlag(baseRedirect) : baseRedirect,
        skipBrowserRedirect: native,
        scopes: 'email profile openid',
        // Force Microsoft to show the account picker EVERY time. Without this,
        // Microsoft silently reuses whichever account is already active in the
        // browser (e.g. a shared alerts@ mailbox in the same tenant), so a user
        // with multiple Microsoft accounts gets signed in as the wrong one with
        // no chance to choose. select_account always surfaces the chooser.
        queryParams: {
          prompt: 'select_account',
        },
      },
    });

    if (error) {
      return { success: false, error: error.message };
    }

    if (native && data?.url) {
      await openInSystemBrowser(data.url);
    }

    return { success: true };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Sign in with Apple OAuth
 */
export async function signInWithApple(redirectTo?: string): Promise<{ success: boolean; error?: string }> {
  const supabase = getSupabase();

  if (!supabase) {
    return { success: false, error: 'Supabase not configured' };
  }

  try {
    // Inside the Mindy iOS/Android app, Google refuses WebView sign-in, so the
    // provider page opens in the system browser and /app/auth/callback?native=1
    // deep-links a one-time PKCE code back into the app (src/lib/native/).
    const native = isNativeApp();
    const baseRedirect = redirectTo || `${window.location.origin}/app/auth/callback`;
    // In the app, the PKCE client (src/lib/native/oauth-pkce.ts) so only a one-time code is handed back.
    // Fail closed if the native PKCE client is unavailable — never fall back to the implicit-flow main client.
    const oauthClient = native ? getNativeOAuthClient() : supabase;
    if (!oauthClient) {
      return { success: false, error: 'Supabase not configured' };
    }
    const { data, error } = await oauthClient.auth.signInWithOAuth({
      provider: 'apple',
      options: {
        redirectTo: native ? withNativeFlag(baseRedirect) : baseRedirect,
        skipBrowserRedirect: native,
        // Apple only returns name on the FIRST authorization; email is always
        // present (may be a private relay address the user chose to share).
        scopes: 'name email',
      },
    });

    if (error) {
      return { success: false, error: error.message };
    }

    if (native && data?.url) {
      await openInSystemBrowser(data.url);
    }

    return { success: true };
  } catch {
    return { success: false, error: 'An unexpected error occurred' };
  }
}

/**
 * Check if user needs onboarding (no NAICS codes set or only defaults)
 */
export function needsOnboarding(naicsCodes: string[] | null | undefined): boolean {
  if (!naicsCodes || naicsCodes.length === 0) return true;

  const DEFAULT_NAICS = ['541512', '541611', '541330', '541990', '561210'];
  const hasOnlyDefaults = naicsCodes.every(code => DEFAULT_NAICS.includes(code));

  return hasOnlyDefaults;
}
