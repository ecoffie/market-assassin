/**
 * A failure to VERIFY a Supabase credential is not the credential being REJECTED.
 *
 * Shared by the server (verifyUserSession in src/lib/api-auth.ts) and the /app client
 * (getSession refresh errors), so it imports nothing. Tests: supabase-auth-failure.unit.test.ts.
 */
export type AuthFailureReason = 'unavailable' | 'rejected';

/**
 * Classify a Supabase `auth.getUser()` failure. Pure (no imports of the error classes, so
 * it is testable with plain shapes). Anything that is not a definitive refusal from the
 * auth server is 'unavailable':
 *  - AuthRetryableFetchError (thrown fetch / 502-504) and AuthUnknownError (unparseable body,
 *    e.g. an HTML 500 page) → unavailable
 *  - any status 0, 408, 429 or >= 500 → unavailable
 *  - a non-auth error (a thrown exception from fetch/runtime) → unavailable
 *  - AuthApiError 4xx, AuthSessionMissingError, AuthInvalidJwtError → rejected
 */
export function classifySupabaseAuthFailure(error: unknown): AuthFailureReason {
  if (!error || typeof error !== 'object') return 'unavailable';
  const e = error as { name?: unknown; status?: unknown; __isAuthError?: unknown };
  const name = typeof e.name === 'string' ? e.name : '';
  if (name === 'AuthRetryableFetchError' || name === 'AuthUnknownError') return 'unavailable';
  const status = typeof e.status === 'number' ? e.status : undefined;
  if (status !== undefined && (status === 0 || status === 408 || status === 429 || status >= 500)) {
    return 'unavailable';
  }
  // A definitive refusal from the auth server: an AuthError carrying a 4xx, or one of the
  // client-side "this token is no good" errors.
  if (name === 'AuthSessionMissingError' || name === 'AuthInvalidJwtError') return 'rejected';
  if (status !== undefined && status >= 400 && status < 500) return 'rejected';
  if (name === 'AuthApiError') return 'rejected';
  // Unknown shape (TypeError: fetch failed, AbortError, ...): we did not get an answer.
  return 'unavailable';
}

