/**
 * Policy for the /app global fetch-recovery wrapper: which 401s should trigger a
 * silent MI-token refresh + retry, and which requests are already-retried.
 *
 * Extracted from app/page.tsx so it is unit-testable in isolation — a bug here
 * is exactly the "Invalid two-factor session" class: too narrow a prefix list
 * lets recoverable 401s bounce users to sign-in; including /api/auth/ would
 * recurse the refresh call on its own 401. See src/lib/app/auth-recovery.unit.test.ts.
 */

// Auth endpoints must NEVER trigger token-refresh recovery — refreshing on a
// 401 from the refresh/login call itself would recurse.
export const AUTH_RECOVERY_EXCLUDE = ['/api/auth/'];

// The MI-token-gated route prefixes. A 401 from any of these is recoverable:
// the token is likely expired/near-expiry and a refresh will restore access.
// Kept broad on purpose — /api/access/check is the FIRST call on load and
// /api/pipeline, /api/teaming, /api/mindy/*, /api/alerts/* fire early/often.
export const GATED_MINDY_API_PREFIXES = [
  '/api/app/',
  '/api/access/',
  '/api/pipeline',
  '/api/teaming',
  '/api/pain-points',
  '/api/mindy/',
  '/api/alerts/',
];

/** Extract the path from a full or relative URL (defensive on malformed input). */
function toPath(url: string): string {
  if (!url.startsWith('http')) return url;
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** True if a 401 from this URL should attempt silent token-refresh + retry. */
export function isGatedMindyApi(url: string): boolean {
  const path = toPath(url);
  if (AUTH_RECOVERY_EXCLUDE.some((p) => path.includes(p))) return false;
  return GATED_MINDY_API_PREFIXES.some((p) => path.includes(p));
}

/** A request already replayed after a refresh — don't recover a second time. */
export function skipAuthRecovery(init: RequestInit | undefined): boolean {
  return !!(init as (RequestInit & { __miAuthRetry?: boolean }) | undefined)?.__miAuthRetry;
}

/**
 * The account a request acts as, for deciding which stored MI token may ride on it:
 * the caller's x-user-email header, else an `?email=` on the URL, else the app shell's
 * signed-in email. Lower-cased and trimmed; '' when none is known.
 *
 * Since 2026-12-05 getMIApiHeaders no longer DELETES a token for another account, so the
 * shell's fetch wrapper must not re-attach one either: it only attaches tokens whose email
 * matches this account (see miTokensForAccount).
 */
export function requestAccountEmail(url: string, headers: Headers, shellEmail: string | null | undefined): string {
  const norm = (e: string | null | undefined) => (e || '').toLowerCase().trim();
  const fromHeader = norm(headers.get('x-user-email'));
  if (fromHeader) return fromHeader;
  try {
    const fromQuery = norm(new URL(url, 'http://localhost').searchParams.get('email'));
    if (fromQuery) return fromQuery;
  } catch {
    /* malformed URL: fall back to the shell */
  }
  return norm(shellEmail);
}

/**
 * Decode the email inside an MI token WITHOUT verifying (routing only; the server verifies).
 * Kept local so this module stays dependency-free and unit-testable.
 */
function miTokenEmail(token: string | null | undefined): string | null {
  if (!token) return null;
  try {
    const part = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    // UTF-8 aware, identical to authHeaders.tokenEmail: atob() yields raw bytes, so a
    // non-ASCII email must be percent-decoded or it won't match its own account.
    const bin = typeof atob === 'function' ? atob(part) : Buffer.from(part, 'base64').toString('binary');
    const json = decodeURIComponent(bin.split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
    const email = JSON.parse(json)?.email;
    return typeof email === 'string' ? email.toLowerCase().trim() : null;
  } catch { return null; }
}

/**
 * The ONE rule for which MI credentials a request acting as `actingEmail` may carry, applied
 * to caller-supplied headers AND stored tokens alike (Codex P1 x2, 2026-12-05):
 *  - a token whose email is known and differs from the account is never sent (omitted, never deleted);
 *  - a 2FA token rides only WITH a primary token for the same account, or alone when there is
 *    no primary token anywhere (supplied or stored) — a leftover 2FA token from a previous
 *    account must never authenticate as that account.
 * Mutates `headers` to the final set. Returns true when it removed a supplied header.
 */
export function scopeMiCredentials(
  headers: Headers,
  actingEmail: string,
  stored: { authToken: string | null; twoFactorToken: string | null },
): boolean {
  const want = (actingEmail || '').toLowerCase().trim();
  if (!want) return false;
  const ok = (t: string | null | undefined) => { if (!t) return false; const e = miTokenEmail(t); return !e || e === want; };
  let stripped = false;
  const suppliedAuth = headers.get('x-mi-auth-token');
  const supplied2fa = headers.get('x-mi-2fa-token');
  // Primary: keep a matching supplied one, else attach a matching stored one.
  let auth: string | null = null;
  if (suppliedAuth) { if (ok(suppliedAuth)) auth = suppliedAuth; else stripped = true; }
  if (!auth && ok(stored.authToken)) auth = stored.authToken;
  // Is there a primary token for ANOTHER account anywhere? Then no 2FA token may ride alone.
  const foreignPrimary = (!!suppliedAuth && !ok(suppliedAuth)) || (!!stored.authToken && !ok(stored.authToken));
  const twoFaCandidate = supplied2fa ?? stored.twoFactorToken;
  let twoFa: string | null = null;
  if (twoFaCandidate && ok(twoFaCandidate) && (auth !== null || !foreignPrimary)) twoFa = twoFaCandidate;
  if (supplied2fa && twoFa !== supplied2fa) stripped = true;
  headers.delete('x-mi-auth-token');
  headers.delete('x-mi-2fa-token');
  if (auth) headers.set('x-mi-auth-token', auth);
  if (twoFa) headers.set('x-mi-2fa-token', twoFa);
  return stripped;
}
