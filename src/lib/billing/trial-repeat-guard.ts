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
 * Browser storage only: a different device or browser is not covered, and storage errors (private
 * mode) simply mean no guard.
 */
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY, TEAM_TRIAL_ANNUAL, TEAM_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';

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

const TRIAL_LINK_KEYS = new Set(
  [PRO_TRIAL_MONTHLY, PRO_TRIAL_ANNUAL, TEAM_TRIAL_MONTHLY, TEAM_TRIAL_ANNUAL, PRO_CREDITS_CHECKOUT_PATH]
    .map(linkKey)
    .filter(Boolean) as string[],
);

/** True for any 14-day trial checkout link, whatever query string (e.g. prefilled_email) it carries. */
export function isTrialCheckoutHref(href: string | null | undefined): boolean {
  if (!href) return false;
  const k = linkKey(href);
  return !!k && TRIAL_LINK_KEYS.has(k);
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
