import { describe, it, expect } from 'vitest';
import { scopeMiCredentials } from './auth-recovery';

/** Codex P1 x2 (2026-12-05): the exact headers the wrapper SENDS must never authenticate as another account. */
const tok = (email: string) => `${Buffer.from(JSON.stringify({ email, exp: 4102444800000 })).toString('base64url')}.sig`;
const A = 'a@example.com', B = 'b@example.com';
const sent = (h: Headers) => ({ auth: h.get('x-mi-auth-token'), tf: h.get('x-mi-2fa-token') });

describe('scopeMiCredentials', () => {
  it('older tab acting as B: supplied A primary + leftover B 2FA → nothing sent (the P1)', () => {
    const h = new Headers({ 'x-mi-auth-token': tok(A), 'x-mi-2fa-token': tok(B) });
    const stripped = scopeMiCredentials(h, B, { authToken: tok(A), twoFactorToken: tok(B) });
    expect(sent(h)).toEqual({ auth: null, tf: null });
    expect(stripped).toBe(true);
  });
  it('acting as A with stored A primary + leftover B 2FA → only A primary sent', () => {
    const h = new Headers();
    scopeMiCredentials(h, A, { authToken: tok(A), twoFactorToken: tok(B) });
    expect(sent(h)).toEqual({ auth: tok(A), tf: null });
  });
  it('matching supplied pair is kept', () => {
    const h = new Headers({ 'x-mi-auth-token': tok(A), 'x-mi-2fa-token': tok(A) });
    expect(scopeMiCredentials(h, A, { authToken: null, twoFactorToken: null })).toBe(false);
    expect(sent(h)).toEqual({ auth: tok(A), tf: tok(A) });
  });
  it('2FA-only session (no primary anywhere) still works', () => {
    const h = new Headers();
    scopeMiCredentials(h, B, { authToken: null, twoFactorToken: tok(B) });
    expect(sent(h)).toEqual({ auth: null, tf: tok(B) });
  });
  it('supplied primary for another account is stripped, matching stored primary attached', () => {
    const h = new Headers({ 'x-mi-auth-token': tok(B) });
    scopeMiCredentials(h, A, { authToken: tok(A), twoFactorToken: null });
    expect(sent(h)).toEqual({ auth: tok(A), tf: null });
  });
  it('non-ASCII email: the account keeps its own token (UTF-8 decode)', () => {
    const utf = (email: string) => `${Buffer.from(JSON.stringify({ email, exp: 4102444800000 }), 'utf8').toString('base64url')}.sig`;
    const E = 'josé@ejemplo.com';
    const h = new Headers({ 'x-mi-auth-token': utf(E) });
    expect(scopeMiCredentials(h, E, { authToken: utf(E), twoFactorToken: null })).toBe(false);
    expect(h.get('x-mi-auth-token')).toBe(utf(E));
  });
});
