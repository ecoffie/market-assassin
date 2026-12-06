/**
 * Session failure policy for the /app shell: a failure to VERIFY a credential is not the
 * credential being REJECTED.
 *
 * During a Supabase (or our own) outage, the mint route (/api/auth/mindy-session) answers 503
 * `auth_unavailable`, a refresh can 5xx, or the fetch itself can throw. None of those say the
 * user's session is bad — so none of them may clear stored credentials or tell the user their
 * session expired. Only a definitive 401/403 does that.
 *
 * Pure and dependency-free so it is unit-testable (src/lib/app/session-outage.unit.test.ts).
 */

export type SessionFailure = 'rejected' | 'unavailable';

/** Shown instead of "session expired" when sign-in could not be reached. Non-destructive. */
export const AUTH_UNAVAILABLE_MESSAGE = 'Mindy is having trouble reaching sign-in. Retrying…';

/** Shown once the bootstrap retries are used up. Credentials are still kept. */
export const AUTH_UNAVAILABLE_EXHAUSTED_MESSAGE = "Mindy still can't reach sign-in. Reload the page to try again.";

/** Same, for paths that do not auto-retry: the stored session is kept, a reload tries again. */
export const AUTH_UNAVAILABLE_RELOAD_MESSAGE =
  'Mindy is having trouble reaching sign-in. You are still signed in — reload in a moment to continue.';

/**
 * Classify a failed mint/refresh. `status` is the HTTP status, or null when the fetch threw
 * (network error, timeout, aborted). Only 401/403 are a refusal; everything else — 0, 408,
 * 429, 5xx, an unexpected 4xx, a thrown fetch — is "could not verify".
 */
export function classifySessionFailure(status: number | null | undefined): SessionFailure {
  return status === 401 || status === 403 ? 'rejected' : 'unavailable';
}

/**
 * Outcome of exchanging the live Supabase session for an MI token on /app. 'superseded' = a
 * newer sign-in/out happened while it ran, so it wrote nothing and must change nothing.
 */
export type BootstrapOutcome =
  | 'ok' | 'no-session' | 'rejected' | 'unavailable' | 'superseded' | 'profile-incomplete'
  /** Another tab replaced the stored credential mid-load: nothing applied; re-resolve. */
  | 'credential-changed';

/** One mint attempt: its outcome plus the Supabase account it saw (null if it read no session). */
export type BootstrapAttempt = { outcome: BootstrapOutcome; email: string | null };

/** "Is the sign-in this bootstrap started under still the current one?" (generation + stored token). */
export type BootstrapGuard = {
  generation: number;
  alive: () => boolean;
  /** The stored MI token this flow owns right now. */
  expectedToken: () => string | null;
  /** Accept a token this flow rotated itself as still its own. */
  adopt: (token: string | null) => void;
  ok: () => boolean;
  /** Why ok() fails: effect gone, a newer same-tab sign-in, or another tab changed the token. */
  why: () => 'ok' | 'cancelled' | 'generation' | 'credential';
};

/** What a /app profile load did. 'superseded' = a newer sign-in/out happened; nothing was applied. */
export type ProfileLoadResult = 'ok' | 'superseded' | 'credential-changed' | 'rejected' | 'unavailable' | 'error';

/**
 * What the shell does after a bootstrap that did not succeed.
 *  - 'clear'          : no session, or Supabase refused it → clear stored auth, show sign-in (as before).
 *  - 'use-cached'     : sign-in is unreachable, but this browser already holds an MI token for the
 *                       SAME account as the live session → keep working on it (the server verifies
 *                       the MI token by HMAC, without Supabase).
 *  - 'keep-and-retry' : sign-in is unreachable and there is no usable cached token → keep whatever
 *                       is stored, show AUTH_UNAVAILABLE_MESSAGE, retry later. Never a sign-out.
 *
 * A cached token for a DIFFERENT account is never used (identity comes from the live session).
 */
export function decideBootstrapFailure(input: {
  outcome: Exclude<BootstrapOutcome, 'ok' | 'superseded' | 'profile-incomplete' | 'credential-changed'>;
  liveEmail: string | null | undefined;
  storedTokenEmail: string | null | undefined;
}): 'clear' | 'use-cached' | 'keep-and-retry' {
  if (input.outcome !== 'unavailable') return 'clear';
  const live = (input.liveEmail || '').toLowerCase().trim();
  const stored = (input.storedTokenEmail || '').toLowerCase().trim();
  if (live && stored && live === stored) return 'use-cached';
  return 'keep-and-retry';
}

/** Backoff for re-trying the bootstrap while sign-in is unreachable (ms). Bounded; a reload retries too. */
export const BOOTSTRAP_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;
