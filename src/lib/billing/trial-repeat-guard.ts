/**
 * Repeat free-trial guard, in the browser (2026-11-30).
 *
 * The 14-day trial buttons are Stripe Payment Links, and every one of them redirects to
 * /app/signup?paid=1 after checkout. People who are not signed in yet were coming back and checking
 * out a second time (7 people held two live trials on Nov 28; one wrote "I think I double
 * purchased"). Signed-in Pro / Team / trial accounts never see a trial button already
 * (suppressTrialCardsForPaid, heroTrialOffer), so this covers the gap before sign-in:
 *
 *   - Landing on /app/signup?paid=… records "trial started" in this browser.
 *   - For 14 days after that, a click on ANY trial checkout link, on any page, goes back to
 *     /app/signup?paid=1&again=1 (finish creating the account) instead of opening Stripe again.
 *   - The signup page offers "Starting a trial for someone else?", which clears the record.
 *
 * A signed-in browser is let through ONLY when the server confirms its plan is Free (confirmSessionPlan →
 * decideRepeatTrialClick): "finish creating your account" is a dead end for someone who already has one
 * (2026-12-02: a free member reported "Not able to upgrade from the free plan"). A token alone is not
 * proof: trial buttons also render with no plan check on /home, /lifetime and /market-intelligence, so a
 * signed-in TRIALIST must still be stopped (sent to Billing), and an expired token or a failed lookup is
 * UNKNOWN and keeps the guard on.
 *
 * Browser storage only: a different device or browser is not covered, and storage errors (private
 * mode) simply mean no guard.
 */
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY, TEAM_TRIAL_ANNUAL, TEAM_TRIAL_MONTHLY, TRIAL_START_PATH } from '@/components/public-site/pricing/app-plan-links';

export const TRIAL_STARTED_KEY = 'mindy_trial_started_at';
export const TRIAL_GUARD_DAYS = 14;
export const TRIAL_AGAIN_URL = '/app/signup?paid=1&again=1';

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Navigation seam (jsdom's location.assign can't be spied on). */
export const trialNav = { go: (url: string) => { window.location.assign(url); } };

const linkKey = (href: string): string | null => {
  try {
    const u = new URL(href, 'https://getmindy.ai');
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
};

const PRO_CREDITS_CHECKOUT_PATH = '/api/checkout/pro-credits';
/** Same-site trial checkout routes (the /pricing CTAs reach Stripe through these). */
const SAME_SITE_TRIAL_PATHS = new Set([PRO_CREDITS_CHECKOUT_PATH, TRIAL_START_PATH]);

const TRIAL_LINK_KEYS = new Set(
  [PRO_TRIAL_MONTHLY, PRO_TRIAL_ANNUAL, TEAM_TRIAL_MONTHLY, TEAM_TRIAL_ANNUAL, ...SAME_SITE_TRIAL_PATHS]
    .map(linkKey)
    .filter(Boolean) as string[],
);

/** True for any 14-day trial checkout link, whatever query string (e.g. prefilled_email) it carries. */
export function isTrialCheckoutHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const k = linkKey(href);
  if (k && TRIAL_LINK_KEYS.has(k)) return true;
  try {
    const u = new URL(href, 'https://getmindy.ai');
    if (
      SAME_SITE_TRIAL_PATHS.has(u.pathname.replace(/\/+$/, '')) &&
      (u.host === 'getmindy.ai' || (typeof window !== 'undefined' && u.host === window.location.host))
    ) {
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

/** True for the page Stripe redirects to after a trial checkout (Payment Links or /api/checkout/pro-credits). */
export function isPostCheckoutPage(pathname: string, search: string): boolean {
  const clean = pathname.replace(/\/+$/, '');
  const sp = new URLSearchParams(search);
  if (clean === '/app/signup' && sp.has('paid')) return true;
  if (clean === '/app' && sp.get('trial') === 'started') return true;
  return false;
}

export function markTrialStarted(storage: KV, now: number = Date.now()): void {
  try { storage.setItem(TRIAL_STARTED_KEY, String(now)); } catch { /* storage blocked */ }
}

export function clearTrialStarted(storage: KV): void {
  try { storage.removeItem(TRIAL_STARTED_KEY); } catch { /* storage blocked */ }
}

/** The signed-in Mindy session token every Mindy page sends to /api/app/me. */
export const MI_AUTH_TOKEN_KEY = 'mi_beta_auth_token';
/** Where a signed-in paid / trialing member goes instead of a second trial checkout. */
export const TRIAL_BILLING_URL = '/app?panel=settings&section=credits&tab=billing';

export function readSessionToken(storage: Pick<Storage, 'getItem'>): string | null {
  try { return storage.getItem(MI_AUTH_TOKEN_KEY) || null; } catch { return null; }
}

/**
 * The plan the SERVER confirms for this session token (/api/app/me verifies it), or null when it cannot be
 * confirmed: no token, a rejected/expired token, a non-2xx, a network error, or a response with no plan.
 * null is UNKNOWN, never "free".
 */
export const CONFIRM_SESSION_TIMEOUT_MS = 4_000;

export async function confirmSessionPlan(
  token: string | null,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  timeoutMs: number = CONFIRM_SESSION_TIMEOUT_MS,
): Promise<string | null> {
  if (!token) return null;
  const timeoutCtrl = new AbortController();
  const onOuterAbort = () => timeoutCtrl.abort();
  if (signal?.aborted) return null;
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timeoutCtrl.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const lookup = (async (): Promise<string | null> => {
      const r = await fetchImpl('/api/app/me', {
        headers: { 'x-mi-auth-token': token },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: timeoutCtrl.signal,
      });
      if (!r.ok) return null;
      const d = (await r.json()) as {
        email?: unknown;
        plan?: unknown;
        proFeatures?: unknown;
        trialCheckoutEligible?: unknown;
      } | null;
      if (!d || typeof d.email !== 'string' || !d.email.trim()) return null;
      const plan = typeof d.plan === 'string' ? d.plan.trim() : '';
      // proFeatures=true OR trialCheckoutEligible=false means the server positively confirmed paid/trial/team
      // access — route to Billing even if plan degraded to "free".
      if (d.proFeatures === true || d.trialCheckoutEligible === false) {
        return plan && plan !== 'free' ? plan : 'pro';
      }
      if (!plan) return null;
      // Confirming "free" requires BOTH proFeatures===false AND trialCheckoutEligible===true (every
      // server entitlement and trial source read cleanly with zero errors). Unknown/null fails closed.
      if (plan === 'free' && (d.proFeatures !== false || d.trialCheckoutEligible !== true)) return null;
      return plan;
    })();
    return await Promise.race([lookup, timedOut]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * A trial-link click in a browser that recorded a trial in the last 14 days:
 *   - server-confirmed Free  → checkout (the original link);
 *   - any other confirmed plan (Pro / Team / Enterprise, including a trial) → Billing, never a second trial;
 *   - unknown (no token, rejected token, lookup failed) → "finish creating your account", as before.
 */
export type RepeatTrialAction = 'checkout' | 'billing' | 'again';
export function decideRepeatTrialClick(confirmedPlan: string | null): RepeatTrialAction {
  if (confirmedPlan === 'free') return 'checkout';
  if (confirmedPlan) return 'billing';
  return 'again';
}

export type TrialMarkerState = 'recent' | 'none' | 'unreadable';

export function readTrialStartedState(storage: KV, now: number = Date.now()): TrialMarkerState {
  let raw: string | null = null;
  try { raw = storage.getItem(TRIAL_STARTED_KEY); } catch { return 'unreadable'; }
  const at = Number(raw);
  if (!raw || !Number.isFinite(at) || at <= 0) return 'none';
  const age = now - at;
  return age >= 0 && age < TRIAL_GUARD_DAYS * 86_400_000 ? 'recent' : 'none';
}

export function trialStartedRecently(storage: KV, now: number = Date.now()): boolean {
  return readTrialStartedState(storage, now) === 'recent';
}
