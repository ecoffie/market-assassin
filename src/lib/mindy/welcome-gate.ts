/**
 * THE /welcome GATE in /app — when a signed-in account with no saved profile is sent to the
 * intent router instead of the app.
 *
 * ── THE LOOP THIS CLOSES (customer report, 2026-12-01) ─────────────────────────────────
 * A brand-new Pro-trial account on /welcome chose "Explore the market → Open the Map" and was
 * sent straight back to /welcome, every time:
 *
 *   /welcome ─click─▶ /opportunity-map
 *       ─▶ SIGNED_IN_APP_REDIRECT_JS (app-shell.ts, #2407): a signed-in visitor of the standalone
 *          map is moved to the same view inside the app → /app?panel=map
 *       ─▶ /app loadUserProfile: needsOnboarding (no profile row yet) → onboardingRedirectPath(null)
 *       ─▶ /welcome   (no `next` — the map's own address was dropped on the way)
 *
 * Each hop was right on its own; together they made the Map unreachable for every new account
 * until it saved a company profile — which /welcome promises is never required to browse.
 * Signed out there is no MI token, so the map never redirects, which is why a signed-out
 * reproduction stays on the map.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────────────────
 * /welcome is for an account that arrived WITHOUT an intent. It is skipped when
 *   1. the /app address already names a destination (`?panel=…` — the map shell, a deep link
 *      from an email or a map action). Routing that to /welcome would swallow the intent the
 *      router exists to preserve;
 *   2. this account already made a /welcome choice in this browser. Once they have chosen, the
 *      router has done its job; showing it again is the loop, not onboarding.
 * A bare /app (or /app?next=…, which /welcome carries through) for an account that has not
 * chosen still goes to /welcome, exactly as before.
 *
 * Pure: no window, no DOM — unit-tested in welcome-gate.unit.test.ts.
 */

/** localStorage key written when a /welcome choice is clicked. Per-browser convenience only. */
export const WELCOME_CHOSEN_KEY = 'mindy_welcome_chosen';

/** The value a /welcome choice stores. `email` is null when /welcome did not know the user. */
export function encodeWelcomeChosen(email: string | null | undefined, choice: string, now: number): string {
  const em = (email || '').trim().toLowerCase();
  return JSON.stringify({ email: em || null, choice, at: now });
}

/**
 * True when the stored marker belongs to this account. A marker written while /welcome did not
 * know who the user was (email null) counts for whoever is signed in now — that visitor chose.
 * A marker for a DIFFERENT email never counts: another account on this browser has not chosen.
 */
export function welcomeChosenBy(stored: string | null | undefined, email: string | null | undefined): boolean {
  if (!stored) return false;
  try {
    const v = JSON.parse(stored) as { email?: unknown; choice?: unknown };
    if (!v || typeof v !== 'object' || typeof v.choice !== 'string' || !v.choice) return false;
    if (v.email === null || v.email === undefined) return true;
    if (typeof v.email !== 'string') return false;
    return v.email === (email || '').trim().toLowerCase();
  } catch {
    return false;
  }
}

/** True when an /app address explicitly names the surface the user is going to. */
export function appUrlNamesDestination(search: string | null | undefined): boolean {
  const panel = new URLSearchParams(search || '').get('panel');
  return !!panel && panel.trim().length > 0;
}

export interface WelcomeGateInput {
  /** From /api/access/check — the account has no saved profile. */
  needsOnboarding: boolean;
  /** window.location.pathname of /app. */
  pathname: string;
  /** window.location.search of /app. */
  search: string;
  /** welcomeChosenBy(...) for the signed-in email. */
  chosen: boolean;
}

/** Should /app send this signed-in account to the /welcome intent router? */
export function shouldRouteToWelcome(input: WelcomeGateInput): boolean {
  if (!input.needsOnboarding) return false;
  if (input.pathname.startsWith('/app/onboarding')) return false;
  if (appUrlNamesDestination(input.search)) return false;
  if (input.chosen) return false;
  return true;
}
