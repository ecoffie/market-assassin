/**
 * Keep the browser's Supabase session through a sign-in OUTAGE (Q6, Reviewer B on #3020).
 *
 * supabase-js (auth-js 2.90 `_callRefreshToken`) removes the stored session and emits SIGNED_OUT
 * whenever a token refresh fails with anything other than an `AuthRetryableFetchError`. Only a
 * thrown fetch and HTTP 502/503/504 count as retryable there; a JSON 500 or a 429 is parsed into
 * an `AuthApiError`, so a Supabase outage or rate limit signs the person out of /app — before
 * /app's own outage handling (src/lib/app/session-outage.ts) ever sees it.
 *
 * This wraps the client's fetch: a REFRESH-token request answered with 408, 429 or any 5xx is
 * turned into a thrown fetch error, which auth-js classifies as retryable. It then keeps the
 * session, retries with its own bounded backoff, and getSession() reports the error, which
 * /app's bootstrap already treats as "unavailable" (never a sign-out).
 *
 * A real refusal is untouched: an invalid / reused / revoked refresh token is a 4xx (400/401/403),
 * so it still removes the session exactly as before. No other request is changed.
 */

/** Statuses that mean "could not answer", not "refused". Mirrors classifySupabaseAuthFailure. */
export function isRefreshOutageStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** True only for GoTrue's refresh-token grant: POST {url}/auth/v1/token?grant_type=refresh_token. */
export function isRefreshTokenRequest(url: string): boolean {
  try {
    const u = new URL(url);
    return u.pathname.endsWith('/auth/v1/token') && u.searchParams.get('grant_type') === 'refresh_token';
  } catch {
    return false;
  }
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export class SupabaseRefreshUnavailableError extends TypeError {
  readonly status: number;
  constructor(status: number) {
    super(`Supabase token refresh unavailable (HTTP ${status})`);
    this.name = 'SupabaseRefreshUnavailableError';
    this.status = status;
  }
}

/**
 * `base` defaults to the global fetch, resolved at call time (so test stubs and polyfills apply).
 */
export function withRefreshOutageGuard(base?: typeof fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await (base ?? fetch)(input, init);
    if (isRefreshOutageStatus(res.status) && isRefreshTokenRequest(urlOf(input))) {
      throw new SupabaseRefreshUnavailableError(res.status);
    }
    return res;
  };
}
