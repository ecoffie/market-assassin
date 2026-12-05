import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestAccountEmail } from './auth-recovery';
import { miTokensForAccount } from '@/components/app/authHeaders';

// 2026-12-05: getMIApiHeaders' stale-token guard used to DELETE the stored MI tokens whenever
// a caller named a different email, which signed a Pro user out of every surface while the
// /app shell kept saying "Pro Plan". It now only omits a mismatched token from that request.
// These tests pin the /app side: the shell's fetch wrapper and its access check must never
// re-attach a stored token for a different account than the request acts as.

const b64url = (s: string) => Buffer.from(s).toString('base64url');
// Fixed exp: the payload is only decoded for its email, never checked against a clock.
const tokenFor = (email: string) => `${b64url(JSON.stringify({ email, exp: 4102444800000 }))}.sig`;
const A = 'first.account@example.com';
const B = 'second.account@example.com';

let store: Record<string, string>;
beforeEach(() => {
  store = {};
  const ls = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
  vi.stubGlobal('window', { localStorage: ls });
  vi.stubGlobal('localStorage', ls);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('requestAccountEmail — which account a request acts as', () => {
  it('x-user-email wins', () => {
    expect(requestAccountEmail('/api/app/x?email=' + A, new Headers({ 'x-user-email': ' Second.Account@Example.com ' }), A)).toBe(B);
  });
  it('then ?email= on the URL (relative or absolute)', () => {
    expect(requestAccountEmail(`/api/access/check?email=${encodeURIComponent(B)}`, new Headers(), A)).toBe(B);
    expect(requestAccountEmail(`https://getmindy.ai/api/app/x?email=${encodeURIComponent(B)}`, new Headers(), A)).toBe(B);
  });
  it('then the shell email', () => {
    expect(requestAccountEmail('/api/app/x', new Headers(), A)).toBe(A);
  });
  it("'' when nothing is known", () => {
    expect(requestAccountEmail('/api/app/x', new Headers(), null)).toBe('');
  });
});

describe('the shell never attaches another account\'s stored token', () => {
  // What the wrapper does: account = requestAccountEmail(...), tokens = miTokensForAccount(account).
  const tokensForRequest = (url: string, headers: HeadersInit, shell: string | null) =>
    miTokensForAccount(requestAccountEmail(url, new Headers(headers), shell));

  it('stored token for A, request acting as B (x-user-email) → no token attached, storage intact', () => {
    store.mi_beta_auth_token = tokenFor(A);
    store.mi_beta_2fa_token = tokenFor(A);
    expect(tokensForRequest('/api/app/pipeline', { 'x-user-email': B }, A)).toEqual({ authToken: null, twoFactorToken: null });
    expect(store.mi_beta_auth_token).toBe(tokenFor(A));
    expect(store.mi_beta_2fa_token).toBe(tokenFor(A));
  });

  it('stored token for A, request with ?email=B → no token attached', () => {
    store.mi_beta_auth_token = tokenFor(A);
    expect(tokensForRequest(`/api/access/check?email=${encodeURIComponent(B)}`, {}, A).authToken).toBeNull();
  });

  it('matching account carries the token', () => {
    store.mi_beta_auth_token = tokenFor(A);
    expect(tokensForRequest('/api/app/pipeline', {}, A).authToken).toBe(tokenFor(A));
    expect(tokensForRequest('/api/app/pipeline', { 'x-user-email': A }, B).authToken).toBe(tokenFor(A));
  });

  it('loadUserProfile switching A→B: the access check for B carries B\'s token (just stored by the B sign-in)', () => {
    store.mi_beta_auth_token = tokenFor(B); // loginWithPassword(B) stored it; shell still says A
    expect(tokensForRequest(`/api/access/check?email=${encodeURIComponent(B)}`, {}, A).authToken).toBe(tokenFor(B));
    // …and A's leftover token is never sent on B's access check.
    store.mi_beta_auth_token = tokenFor(A);
    expect(tokensForRequest(`/api/access/check?email=${encodeURIComponent(B)}`, {}, A).authToken).toBeNull();
  });
});

describe('/app source wiring', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
  const wrapper = src.slice(src.indexOf('window.fetch = async'), src.indexOf('window.fetch = originalFetch'));

  it('the fetch wrapper attaches only the acting account\'s tokens, first send and replay', () => {
    expect(wrapper).toMatch(/const actingEmail = requestAccountEmail\(url, headers, emailRef\.current\);/);
    expect(wrapper).toMatch(/const strippedSupplied = scopeMiCredentials\(headers, actingEmail, rawStored\);/);
    expect(wrapper).toMatch(/const fresh = miTokensForAccount\(actingEmail\);/);
    expect(wrapper).not.toMatch(/localStorage\.getItem\(MI_AUTH_TOKEN_KEY\)/);
    expect(wrapper).not.toMatch(/localStorage\.getItem\(TWO_FACTOR_TOKEN_KEY\)/);
  });

  it('both access-check attempts name the account and carry only its tokens', () => {
    expect(src).toMatch(/const getTwoFactorHeaders = useCallback\(\(forEmail: string\)[\s\S]{0,200}miTokensForAccount\(forEmail\);\s*const headers: Record<string, string> = \{\};/);
    // No raw x-user-email header on the access check: a non-Latin-1 email would throw in Headers().
    expect(src).not.toMatch(/\{ 'x-user-email': forEmail \}/);
    // Both access-check URLs name the account via encoded ?email=.
    expect(src.match(/\/api\/access\/check\?email=\$\{encodeURIComponent\(userEmail\)\}/g)?.length).toBeGreaterThanOrEqual(2);
    // Both attempts build their init from ONE helper that carries the account's headers
    // (it also marks the outage-fallback check so the shell's 401 recovery stays out of it).
    expect(src).toMatch(/const accessCheckInit = \(\): RequestInit => \(\{\s*headers: getTwoFactorHeaders\(userEmail\),/);
    expect(src.match(/\/api\/access\/check\?email=\$\{encodeURIComponent\(userEmail\)\}`, accessCheckInit\(\)\)/g)?.length).toBe(2);
    expect(src).not.toMatch(/getTwoFactorHeaders\(\)/);
    expect(src).toMatch(/const token = miTokensForAccount\(userEmail\)\.authToken;/);
  });

  it('401 replay: no token for the account → original 401, and stale MI headers are never carried forward', () => {
    expect(src).toMatch(/const fresh = miTokensForAccount\(actingEmail\);[\s\S]{0,200}if \(!fresh\.authToken && !fresh\.twoFactorToken\) return res;/);
    expect(src).toMatch(/retryHeaders\.delete\('x-mi-auth-token'\);\s*retryHeaders\.delete\('x-mi-2fa-token'\);/);
  });

  it('wrapper scopes caller-supplied AND stored MI headers through scopeMiCredentials (email-less getMIApiHeaders() callers)', () => {
    expect(wrapper).toMatch(/const rawStored = miTokensForAccount\(\);/);
    expect(wrapper).toMatch(/scopeMiCredentials\(headers, actingEmail, rawStored\)/);
  });

  it('session recovery owns the failed request account and never clears a newer sign-in', () => {
    expect(src).toMatch(/handleAppSessionExpired = useCallback\(async \(forAccount\?: string\)/);
    expect(src).toMatch(/if \(want && storedEmail && storedEmail !== want\) return false;/);
    expect(src).toMatch(/if \(nowToken !== token\) return false;\s*clearStoredAppAuth\(\);/);
    expect(src).toMatch(/await handleAppSessionExpired\(actingEmail\)/);
    // /api/auth/* is never re-scoped by the wrapper
    expect(src).toMatch(/if \(!isGatedMindyApi\(url\) && \/\\\/api\\\/auth\\\/\/\.test\(url\)\) return originalFetch\(input, init\);/);
  });

  it('stale tab never overwrites or deletes a newer cross-tab session', () => {
    expect(src).toMatch(/rfData\.sessionToken && localStorage\.getItem\(MI_AUTH_TOKEN_KEY\) === token\)/);
    // Clear only this account's (or unknown) credentials; the block also keeps an owned-token
    // snapshot in step with its own removal (Codex round 6).
    expect(src).toMatch(/if \(!storedOwner \|\| storedOwner === userEmail\.toLowerCase\(\)\.trim\(\)\) \{\s*clearStoredAppAuth\(\);/);
    expect(src).toMatch(/if \(localStorage\.getItem\(MI_AUTH_TOKEN_KEY\) !== token\) return false;\s*localStorage\.setItem\(MI_AUTH_TOKEN_KEY, data\.sessionToken\)/);
  });
});
