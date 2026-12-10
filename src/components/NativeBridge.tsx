'use client';

/**
 * Runs only inside the Mindy iOS/Android app (Capacitor shell in /mobile). No-op on the web.
 *
 *  1. Deep links  — `ai.getmindy.app://auth?to=/path&code=<one-time PKCE code>` from
 *     /app/auth/native-return: close the system browser, redeem the code with the verifier stored
 *     in this WebView (src/lib/native/oauth-pkce.ts), then open the destination signed in.
 *  2. Android back button — walk WebView history, exit at the root.
 *  3. Push — once signed in, ask permission, register the device token with
 *     /api/app/push-token, and open the notification's `url` (same-site path) on tap.
 */
import { useEffect } from 'react';
import { isNativeApp, nativePlatform, safeReturnPath, NATIVE_SCHEME } from '@/lib/native/platform';
import { MINDY_AUTH_CHANGED_EVENT, NativePushLifecycle } from '@/lib/native/push-lifecycle';
import { getMIApiHeaders, storedMIEmail } from '@/components/app/authHeaders';
import { getSupabase } from '@/lib/supabase/client';

/**
 * Push is OFF until a platform is listed in NEXT_PUBLIC_MOBILE_PUSH_PLATFORMS ("ios,android").
 * ⚠️ Android must not be listed before mobile/android/app/google-services.json ships in the
 * store build: PushNotifications.register() without Firebase crashes the Android app.
 */
function pushEnabledFor(platform: string): boolean {
  const raw = process.env.NEXT_PUBLIC_MOBILE_PUSH_PLATFORMS || '';
  return raw.split(',').map((p) => p.trim().toLowerCase()).includes(platform);
}

// Capacitor can return a previously delivered launch URL after WebView navigation.
const recentOAuthReturns = new Set<string>();
const OAUTH_RETURN_STORAGE_KEY = 'mindy.native.oauth-returns';
const MAX_RECENT_OAUTH_RETURNS = 32;

async function claimOAuthReturn(value: string): Promise<(() => void) | null> {
  let marker = value;
  let hashed = false;
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    marker = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    hashed = true;
  } catch { /* fall back to in-memory deduplication */ }
  if (recentOAuthReturns.has(marker)) return null;
  recentOAuthReturns.add(marker);
  if (recentOAuthReturns.size > MAX_RECENT_OAUTH_RETURNS) {
    const oldest = recentOAuthReturns.values().next().value;
    if (oldest) recentOAuthReturns.delete(oldest);
  }
  if (hashed) {
    try {
      const completed = (sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY) ?? '').split(' ');
      if (completed.includes(marker)) return null;
    } catch { /* in-memory deduplication still applies */ }
  }
  return () => {
    if (!hashed) return;
    try {
      const stored = (sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY) ?? '').split(' ').filter(Boolean);
      sessionStorage.setItem(OAUTH_RETURN_STORAGE_KEY, [...stored, marker].slice(-MAX_RECENT_OAUTH_RETURNS).join(' '));
    } catch { /* in-memory deduplication still applies */ }
  };
}

async function openDeepLink(raw: string, initial = false) {
  if (!raw.startsWith(`${NATIVE_SCHEME}://`)) return;
  let to = '/app';
  let code: string | null = null;
  try {
    // Custom-scheme URLs parse fine with a dummy base swap. Any fragment is ignored on purpose.
    const u = new URL(raw.replace(`${NATIVE_SCHEME}://`, 'https://native.invalid/'));
    to = safeReturnPath(u.searchParams.get('to'));
    code = u.searchParams.get('code');
  } catch { /* fall back to /app */ }
  if (code && !/^[A-Za-z0-9-]{8,128}$/.test(code)) return;
  // A remembered initial URL without a code must not navigate on every mount either.
  const finish = code || initial ? await claimOAuthReturn(code ? `code:${code}` : `launch:${raw}`) : undefined;
  if (finish === null) return;
  void import('@capacitor/browser').then(({ Browser }) => Browser.close()).catch(() => {});
  let completed = !code;
  try {
    if (code) {
      const { completeNativeOAuth } = await import('@/lib/native/oauth-pkce');
      completed = await completeNativeOAuth(code);
      if (!completed) to = '/app';
    }
  } catch {
    to = '/app';
  } finally {
    // A PKCE code is single-use and its verifier is gone once an attempt settles, so a failed
    // launch URL must be recorded too or Android's sticky getLaunchUrl() replays it forever.
    finish?.();
  }
  if (!completed && window.location.pathname === to) return;
  window.location.href = safeReturnPath(to);
}

export default function NativeBridge() {
  useEffect(() => {
    if (!isNativeApp()) return;
    let disposed = false;
    const cleanups: Array<() => void> = [];

    void (async () => {
      try {
        const { App } = await import('@capacitor/app');
        const handleLink = ({ url }: { url: string }) => {
          if (!disposed) void openDeepLink(url);
        };
        const link = await App.addListener('appUrlOpen', handleLink);
        if (disposed) {
          void link.remove();
          return;
        }
        cleanups.push(() => { void link.remove(); });
        void App.getLaunchUrl().then((launch) => {
          if (launch && !disposed) void openDeepLink(launch.url, true);
        }).catch(() => console.warn('[NativeBridge] launch URL unavailable'));
        const back = await App.addListener('backButton', ({ canGoBack }) => {
          if (canGoBack) window.history.back();
          else void App.exitApp();
        });
        if (disposed) {
          void back.remove();
          return;
        }
        cleanups.push(() => { void back.remove(); });
      } catch (err) {
        console.error('[NativeBridge] app listeners failed', err);
      }

      const platform = nativePlatform();
      if (!platform || !pushEnabledFor(platform) || disposed) return;

      try {
        const { PushNotifications } = await import('@capacitor/push-notifications');
        const lifecycle = new NativePushLifecycle({
          platform,
          storage: typeof window !== 'undefined' ? window.localStorage : null,
          fetchFn: fetch,
          getHeaders: (email) => getMIApiHeaders(email, { 'Content-Type': 'application/json' }),
          plugin: PushNotifications,
        });

        const regListener = await PushNotifications.addListener('registration', async ({ value }) => {
          await lifecycle.onDeviceToken(value);
        });
        cleanups.push(() => { void regListener.remove(); });

        const errListener = await PushNotifications.addListener('registrationError', (err) => {
          console.error('[NativeBridge] push registration failed', err);
        });
        cleanups.push(() => { void errListener.remove(); });

        const actionListener = await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
          const url = (notification.data as { url?: string } | undefined)?.url;
          window.location.href = safeReturnPath(url);
        });
        cleanups.push(() => { void actionListener.remove(); });

        const sync = (emailOverride?: string | null) => {
          const target = emailOverride !== undefined ? emailOverride : storedMIEmail();
          void lifecycle.syncAccount(target).catch((err) => {
            console.error('[NativeBridge] push lifecycle sync failed', err);
          });
        };

        // Expose best-effort native push unregister hook for non-/app sign-out (e.g. account menu on map/public pages).
        const win = window as unknown as { __mindyNativeUnregisterPush?: () => Promise<void> };
        win.__mindyNativeUnregisterPush = () => lifecycle.syncAccount(null);
        cleanups.push(() => { delete win.__mindyNativeUnregisterPush; });

        // Bind to Supabase auth lifecycle (sign-in, sign-out, account switch).
        const supabase = getSupabase();
        if (supabase) {
          const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            const miEmail = storedMIEmail();
            const supaEmail = session?.user?.email?.toLowerCase().trim() ?? null;
            if (event === 'SIGNED_OUT') sync(null);
            else if (supaEmail && miEmail && supaEmail !== miEmail) sync(null);
            else sync(miEmail);
          });
          cleanups.push(() => { subscription.unsubscribe(); });
        }

        // Catch same-tab MI sign-in/sign-out, cross-tab token updates, and OS notification opt-out on app resume.
        const onAuthChanged = () => sync();
        const onStorage = (e: StorageEvent) => {
          if (e.key === null || e.key === 'mi_beta_auth_token') sync();
        };
        const onVisible = () => {
          if (document.visibilityState === 'visible') sync();
        };
        const onOnline = () => {
          void lifecycle.flushPendingRevocations().catch((err) => {
            console.error('[NativeBridge] pending push revocation flush failed', err);
          });
        };
        window.addEventListener(MINDY_AUTH_CHANGED_EVENT, onAuthChanged);
        window.addEventListener('storage', onStorage);
        window.addEventListener('online', onOnline);
        document.addEventListener('visibilitychange', onVisible);
        cleanups.push(() => {
          window.removeEventListener(MINDY_AUTH_CHANGED_EVENT, onAuthChanged);
          window.removeEventListener('storage', onStorage);
          window.removeEventListener('online', onOnline);
          document.removeEventListener('visibilitychange', onVisible);
        });

        sync();
      } catch (err) {
        console.error('[NativeBridge] push setup failed', err);
      }
    })();

    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, []);

  return null;
}
