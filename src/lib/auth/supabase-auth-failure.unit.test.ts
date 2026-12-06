/**
 * A failure to VERIFY a Supabase credential is not the credential being REJECTED.
 *
 * Driven with the REAL auth-js error classes (what supabase.auth.getUser() returns) plus the
 * plain shapes a thrown fetch produces, so a version bump that renames a class fails here.
 */
import { describe, expect, it } from 'vitest';
import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} from '@supabase/auth-js';
import { classifySupabaseAuthFailure } from './supabase-auth-failure';

describe('classifySupabaseAuthFailure — unavailable (could not verify)', () => {
  it.each([
    ['thrown fetch (status 0)', new AuthRetryableFetchError('fetch failed', 0)],
    ['gateway 502', new AuthRetryableFetchError('Bad Gateway', 502)],
    ['503', new AuthRetryableFetchError('Service Unavailable', 503)],
    ['504 timeout', new AuthRetryableFetchError('Gateway Timeout', 504)],
    ['unparseable body (HTML 500 page)', new AuthUnknownError('Unexpected token <', new SyntaxError('x'))],
    ['AuthApiError 500', new AuthApiError('internal', 500, undefined)],
    ['AuthApiError 429 rate limited', new AuthApiError('rate limit', 429, 'over_request_rate_limit')],
    ['AuthApiError 408', new AuthApiError('timeout', 408, undefined)],
    ['TypeError: fetch failed', new TypeError('fetch failed')],
    ['AbortError', Object.assign(new Error('aborted'), { name: 'AbortError' })],
    ['a bare string', 'boom'],
    ['null', null],
  ])('%s → unavailable', (_label, err) => {
    expect(classifySupabaseAuthFailure(err)).toBe('unavailable');
  });
});

describe('classifySupabaseAuthFailure — rejected (credential refused)', () => {
  it.each([
    ['403 bad_jwt', new AuthApiError('invalid JWT', 403, 'bad_jwt')],
    ['401', new AuthApiError('unauthorized', 401, undefined)],
    ['400', new AuthApiError('bad request', 400, undefined)],
    ['404 user_not_found', new AuthApiError('User not found', 404, 'user_not_found')],
    ['session_not_found → AuthSessionMissingError', new AuthSessionMissingError()],
    ['AuthInvalidJwtError', new AuthInvalidJwtError('bad jwt')],
  ])('%s → rejected', (_label, err) => {
    expect(classifySupabaseAuthFailure(err)).toBe('rejected');
  });
});
