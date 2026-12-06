import { activeWorkspaceFor } from './activeWorkspace';

/** Decode the email embedded in an MI auth token (base64url `payload.signature`)
 *  WITHOUT verifying the signature — client-side this is only used to detect a
 *  token left over from a DIFFERENT account, never to grant access. */
export function tokenEmail(token: string | null): string | null {
  if (!token) return null;
  try {
    const payload = token.split('.')[0];
    if (!payload) return null;
    const json = JSON.parse(
      decodeURIComponent(
        atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
          .split('')
          .map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
          .join('')
      )
    );
    return typeof json?.email === 'string' ? json.email.toLowerCase().trim() : null;
  } catch {
    return null;
  }
}

/** The email of the MI session stored in this browser, or null when signed out.
 *  Decoded WITHOUT verifying — it only tells a page which account to NAME in a request;
 *  the server still verifies the token (x-mi-auth-token) against that email. */
export function storedMIEmail(): string | null {
  if (typeof window === 'undefined') return null;
  try { return tokenEmail(window.localStorage.getItem('mi_beta_auth_token')); } catch { return null; }
}

/**
 * The stored MI tokens a request acting as `email` may carry. A token whose email is known
 * and differs from `email` is left OUT: never sent, never deleted. With no email (the
 * caller does not name an account) or an undecodable token, behaviour is unchanged.
 */
export function miTokensForAccount(email?: string | null): { authToken: string | null; twoFactorToken: string | null } {
  if (typeof window === 'undefined') return { authToken: null, twoFactorToken: null };
  const want = email ? email.toLowerCase().trim() : '';
  const read = (key: string): string | null => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const rawAuth = read('mi_beta_auth_token');
  const rawTwoFactor = read('mi_beta_2fa_token');
  if (!want) {
    // No account named: still apply the pairing rule — a leftover 2FA token from a different
    // account than the stored primary token must not ride along.
    const authEmail = tokenEmail(rawAuth);
    const tfEmail = tokenEmail(rawTwoFactor);
    const pairedTwoFactor = rawAuth && authEmail && tfEmail && tfEmail !== authEmail ? null : rawTwoFactor;
    return { authToken: rawAuth, twoFactorToken: pairedTwoFactor };
  }
  const matches = (token: string | null) => {
    if (!token) return false;
    const te = tokenEmail(token);
    return !te || te === want;
  };
  const authToken = matches(rawAuth) ? rawAuth : null;
  // The 2FA token may ride only WITH a primary token for this same account, or alone when
  // there is no primary token at all. If a primary token exists for ANOTHER account (e.g. a
  // 2FA sign-in as B, then a password sign-in as A, leaves B's 2FA token behind), a request
  // naming B must not authenticate as B via that leftover 2FA token (Codex P1, #guard r3).
  const twoFactorToken = (rawAuth ? authToken !== null : true) && matches(rawTwoFactor) ? rawTwoFactor : null;
  return { authToken, twoFactorToken };
}

export function getMIApiHeaders(email?: string | null, init?: HeadersInit) {
  const headers = new Headers(init);

  if (email && !headers.has('x-user-email')) {
    headers.set('x-user-email', email);
  }

  if (typeof window !== 'undefined') {
    // STALE-TOKEN GUARD. A token minted for a different account fails every gated route
    // ("two-factor session does not match this account"), and must never be sent on a
    // request acting as someone else (R1). So a token whose email differs from the account
    // this request names is simply NOT ATTACHED to this request.
    //
    // It is no longer DELETED. Until 2026-12-05 a mismatch purged both tokens from
    // localStorage, so one stray call naming another email (a typed address, another tab
    // or page) signed the user out of every surface while the app shell kept showing
    // "Pro Plan" and every gated request ran anonymous (incident 2026-12-05, a Pro
    // password login). A genuinely stale prior-account token is replaced by the next
    // sign-in for the current account, which overwrites it. Coach Mode passes the OWNER
    // email + x-active-workspace, so the owner's token still matches and is attached as
    // before.
    const { authToken, twoFactorToken } = miTokensForAccount(email);

    if (authToken && !headers.has('x-mi-auth-token')) {
      headers.set('x-mi-auth-token', authToken);
    }
    if (twoFactorToken && !headers.has('x-mi-2fa-token')) {
      headers.set('x-mi-2fa-token', twoFactorToken);
    }
    // Coach Mode: when a coach/consultant has switched to a client, every
    // workspace-scoped route can operate as that client via this header. Routes
    // that opt in read x-active-workspace; others fall back to the user's own.
    //
    // SAFETY: only attach it when the active workspace was set by THIS logged-in
    // user (owner stamp matches). A stale key from a prior login is ignored, so
    // it can never silently make you operate as someone else's client.
    const activeWs = activeWorkspaceFor(email);
    if (activeWs && !headers.has('x-active-workspace')) {
      headers.set('x-active-workspace', activeWs);
    }
  }

  return headers;
}

/**
 * True when the headers carry a sign-in token the server could verify (MI token,
 * 2FA token, or a bearer). Without one, a "who am I" route can only answer 401, so a
 * public page skips that request and renders signed-out straight away instead of
 * logging a failed request in every signed-out visitor's console.
 */
export function hasMIAuth(headers: HeadersInit): boolean {
  const h = new Headers(headers);
  return h.has('x-mi-auth-token') || h.has('x-mi-2fa-token') || h.has('authorization');
}

/**
 * authedFetch — the standard fetch for any 2FA-gated `/api/app/*` route.
 *
 * Two failures used to hit users constantly and surface as the SAME confusing
 * error ("Missing two-factor session" / "Failed to load …"):
 *   1. A fetch that forgot to send the MI auth header  → instant 401.
 *   2. A valid-but-EXPIRED token (30-day TTL)          → 401 with no recovery,
 *      leaving the user stuck until a full re-sign-in.
 *
 * This wrapper closes BOTH: it always attaches `getMIApiHeaders(email)`, and on a
 * 401 it transparently mints a fresh token via /api/auth/refresh-mi-session (from
 * the still-decodable expiring token), stores it, and retries the request ONCE.
 * Extracted from the inline version in UnifiedSettingsPanel (Eric QC 2026-06-16)
 * so every panel gets the same recovery instead of re-implementing it per file.
 *
 * Usage mirrors fetch(): `await authedFetch(url, email, init?)`.
 */
export async function authedFetch(
  url: string,
  email?: string | null,
  init: RequestInit = {},
  opts: { accountScoped?: boolean } = {}
): Promise<Response> {
  // accountScoped: the request is about the SIGNED-IN account itself (onboarding,
  // its Vault prefill), never a Coach Mode client — so do not forward
  // x-active-workspace, on the first try or the post-refresh retry.
  const withAuth = (): RequestInit => {
    const headers = getMIApiHeaders(email, (init.headers as HeadersInit) || undefined);
    if (opts.accountScoped) headers.delete('x-active-workspace');
    return { ...init, headers };
  };

  let res = await fetch(url, withAuth());
  if (res.status !== 401) return res;

  // Expired/stale token → try to re-mint once, then retry the original request.
  try {
    const refresh = await fetch('/api/auth/refresh-mi-session', {
      method: 'POST',
      headers: getMIApiHeaders(email, { 'Content-Type': 'application/json' }),
    });
    if (refresh.ok) {
      const j = await refresh.json().catch(() => null);
      if (j?.sessionToken && typeof window !== 'undefined') {
        window.localStorage.setItem('mi_beta_auth_token', j.sessionToken);
      }
      res = await fetch(url, withAuth());
    }
  } catch {
    /* fall through with the original 401 */
  }
  return res;
}
