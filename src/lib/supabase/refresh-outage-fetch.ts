/**
 * Keep the browser's Supabase session through a sign-in OUTAGE (Q6, Reviewer B on #3020; #3082).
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
 * 429 `Retry-After` handling (#3082): when a 429 carries a `Retry-After` header (delta-seconds or
 * HTTP-date), subsequent refresh calls wait until that window expires (up to MAX_REFRESH_RETRY_AFTER_WAIT_MS)
 * or fail fast without hammering the network if the requested delay exceeds the wait cap.
 *
 * A real refusal is untouched: an invalid / reused / revoked refresh token is a 4xx (400/401/403),
 * so it still removes the session exactly as before. No other request is changed.
 */

/** Maximum time (ms) a single refresh retry will sleep to honour a 429 Retry-After header before failing fast. */
export const MAX_REFRESH_RETRY_AFTER_WAIT_MS = 10_000;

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

/**
 * Parse an HTTP `Retry-After` header into milliseconds from `nowMs`.
 * Supports RFC 9110 delta-seconds ("5") and HTTP-date ("Wed, 01 Jan 2025 12:00:12 GMT").
 * Returns null if absent or unparseable.
 */
export function parseRetryAfterMs(header: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds * 1000 : null;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function sleepAbortable(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class SupabaseRefreshUnavailableError extends TypeError {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(status: number, retryAfterMs?: number) {
    super(`Supabase token refresh unavailable (HTTP ${status})`);
    this.name = 'SupabaseRefreshUnavailableError';
    this.status = status;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

/**
 * `base` defaults to the global fetch, resolved at call time (so test stubs and polyfills apply).
 */
export function withRefreshOutageGuard(
  base?: typeof fetch,
  opts?: { maxWaitMs?: number },
): typeof fetch {
  const maxWaitMs = opts?.maxWaitMs ?? MAX_REFRESH_RETRY_AFTER_WAIT_MS;
  let retryAfterUntil = 0;
  let retryAfterSeq = 0;
  let seq = 0;

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const isRefresh = isRefreshTokenRequest(urlOf(input));
    const signal = init?.signal ?? (typeof input === 'object' && input !== null && 'signal' in input ? (input as Request).signal : undefined);
    // Re-check in a loop so a Retry-After extended while sleeping is still honoured (#3082).
    while (isRefresh && retryAfterUntil > 0) {
      const remaining = retryAfterUntil - Date.now();
      if (remaining <= 0) break;
      if (remaining > maxWaitMs) {
        throw new SupabaseRefreshUnavailableError(429, remaining);
      }
      await sleepAbortable(remaining, signal);
    }

    const reqId = ++seq;
    const res = await (base ?? fetch)(input, init);
    if (isRefresh && isRefreshOutageStatus(res.status)) {
      let retryAfterMs: number | undefined;
      if (res.status === 429) {
        const parsed = parseRetryAfterMs(res.headers.get('retry-after'));
        if (parsed !== null && parsed > 0) {
          retryAfterMs = parsed;
          const until = Date.now() + parsed;
          if (until > retryAfterUntil) {
            retryAfterUntil = until;
            retryAfterSeq = Math.max(retryAfterSeq, reqId);
          }
        }
      }
      if (retryAfterMs !== undefined) throw new SupabaseRefreshUnavailableError(res.status, retryAfterMs);
      throw new SupabaseRefreshUnavailableError(res.status);
    }
    // Only clear a Retry-After deadline if this request was issued AFTER the 429 that set it,
    // using a monotonic sequence number so same-millisecond requests cannot erase a newer cooldown (#3082).
    if (isRefresh && reqId > retryAfterSeq) {
      retryAfterUntil = 0;
    }
    return res;
  };
}
