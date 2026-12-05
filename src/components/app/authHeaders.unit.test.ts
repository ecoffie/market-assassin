import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getMIApiHeaders, authedFetch } from './authHeaders';

/**
 * authedFetch is the fix for the "Missing two-factor session" error class
 * (memory: authed_fetch_401_class). Two behaviors MUST hold or the whole class
 * comes back: (1) it always attaches the MI auth header, and (2) on a 401 it
 * re-mints the token via /api/auth/refresh-mi-session and retries ONCE.
 */

const TOKEN = 'tok_abc.sig';

beforeEach(() => {
  // jsdom-free: stub the two browser globals authHeaders touches.
  const store: Record<string, string> = { mi_beta_auth_token: TOKEN };
  vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } } });
  vi.stubGlobal('localStorage', (globalThis as any).window.localStorage);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('getMIApiHeaders', () => {
  it('attaches the auth token + user email header', () => {
    const h = getMIApiHeaders('user@example.com') as Headers;
    expect(h.get('x-mi-auth-token')).toBe(TOKEN);
    expect(h.get('x-user-email')).toBe('user@example.com');
  });

  it('merges an init header (e.g. Content-Type) without dropping auth', () => {
    const h = getMIApiHeaders('user@example.com', { 'Content-Type': 'application/json' }) as Headers;
    expect(h.get('content-type')).toBe('application/json');
    expect(h.get('x-mi-auth-token')).toBe(TOKEN);
  });
});

describe('authedFetch', () => {
  it('sends the auth header on the first request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await authedFetch('/api/app/workspace', 'user@example.com');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const hdrs = init.headers as Headers;
    expect(hdrs.get('x-mi-auth-token')).toBe(TOKEN);
  });

  it('does NOT retry on a 200 (happy path = exactly one call)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await authedFetch('/api/app/workspace', 'user@example.com');

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('on 401 → re-mints via refresh-mi-session, stores the new token, retries once', async () => {
    const NEW_TOKEN = 'tok_fresh.sig';
    const fetchMock = vi.fn()
      // 1st: the gated call 401s (expired token)
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      // 2nd: the refresh call succeeds and hands back a new token
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: NEW_TOKEN }), { status: 200 }))
      // 3rd: the retried gated call now succeeds
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await authedFetch('/api/app/workspace', 'user@example.com');

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // the refresh endpoint was hit
    expect(fetchMock.mock.calls[1][0]).toBe('/api/auth/refresh-mi-session');
    // the fresh token was persisted for future calls
    expect((globalThis as any).localStorage.getItem('mi_beta_auth_token')).toBe(NEW_TOKEN);
  });

  it('retries at most ONCE — a still-401 after refresh returns the 401 (no infinite loop)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: 'tok_new.sig' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('still unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await authedFetch('/api/app/workspace', 'user@example.com');

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(3); // original + refresh + one retry, then stop
  });

  it('if the refresh itself fails, falls through with the original 401 (no throw)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('nope', { status: 500 })); // refresh dies
    vi.stubGlobal('fetch', fetchMock);

    const res = await authedFetch('/api/app/workspace', 'user@example.com');

    expect(res.status).toBe(401);
    // original + refresh attempt, but NO retry (refresh wasn't ok)
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('authedFetch accountScoped (onboarding — Codex review of #3010)', () => {
  // A coach with a client active: getMIApiHeaders forwards x-active-workspace.
  // Onboarding sets up the SIGNED-IN account, so it must never send that header —
  // otherwise one completion splits across the coach's and the client's rows.
  beforeEach(() => {
    localStorage.setItem('mindy_active_workspace', 'org-x-client');
    localStorage.setItem('mindy_active_workspace_owner', 'coach@example.com');
  });

  it('default still forwards the active workspace (Coach Mode unchanged)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await authedFetch('/api/app/profile', 'coach@example.com');
    expect((fetchMock.mock.calls[0][1].headers as Headers).get('x-active-workspace')).toBe('org-x-client');
  });

  it('accountScoped omits it on the first request AND the post-refresh retry', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessionToken: 'tok_new.sig' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await authedFetch('/api/app/vault/prefill', 'coach@example.com', {}, { accountScoped: true });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const first = fetchMock.mock.calls[0][1].headers as Headers;
    const retry = fetchMock.mock.calls[2][1].headers as Headers;
    expect(first.get('x-active-workspace')).toBeNull();
    expect(retry.get('x-active-workspace')).toBeNull();
    expect(first.get('x-mi-auth-token')).toBe(TOKEN);
    expect(retry.get('x-mi-auth-token')).toBe('tok_new.sig');
  });
});

describe('stale-token guard: a mismatched token is omitted, never deleted (Eric, 2026-12-05)', () => {
  // A token whose payload names another account. Before 2026-12-05 a mismatch DELETED both
  // tokens from storage, so one stray call naming a different email signed the user out of
  // every surface. The contract now: not attached to that request, left in storage.
  const b64url = (s: string) => Buffer.from(s).toString('base64url');
  const tokenFor = (email: string) => `${b64url(JSON.stringify({ email, exp: 4102444800000 }))}.sig`;
  const A = 'owner@example.com';
  const B = 'other@example.com';

  beforeEach(() => {
    localStorage.setItem('mi_beta_auth_token', tokenFor(A));
    localStorage.setItem('mi_beta_2fa_token', tokenFor(A));
  });

  it('a request naming another email carries NO token (R1: never send a mismatched token)', () => {
    const h = getMIApiHeaders(B) as Headers;
    expect(h.get('x-mi-auth-token')).toBeNull();
    expect(h.get('x-mi-2fa-token')).toBeNull();
    expect(h.get('x-user-email')).toBe(B);
  });

  it('and leaves both tokens in storage, so the real account keeps working', () => {
    getMIApiHeaders(B);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(tokenFor(A));
    expect(localStorage.getItem('mi_beta_2fa_token')).toBe(tokenFor(A));
    const h = getMIApiHeaders(A) as Headers;
    expect(h.get('x-mi-auth-token')).toBe(tokenFor(A));
    expect(h.get('x-mi-2fa-token')).toBe(tokenFor(A));
  });

  it('matching is case/whitespace-insensitive', () => {
    expect((getMIApiHeaders('  Owner@Example.com ') as Headers).get('x-mi-auth-token')).toBe(tokenFor(A));
  });

  it('a caller naming no account still gets the stored token (unchanged)', () => {
    expect((getMIApiHeaders() as Headers).get('x-mi-auth-token')).toBe(tokenFor(A));
  });

  it('Coach Mode (owner email + active workspace) still attaches the owner token', () => {
    localStorage.setItem('mindy_active_workspace', 'org-x-client');
    localStorage.setItem('mindy_active_workspace_owner', A);
    const h = getMIApiHeaders(A) as Headers;
    expect(h.get('x-mi-auth-token')).toBe(tokenFor(A));
    expect(h.get('x-active-workspace')).toBe('org-x-client');
  });

  it('authedFetch for another email never sends the stored token, and storage survives the 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    await authedFetch('/api/app/workspace', B);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init.headers as Headers).get('x-mi-auth-token')).toBeNull();
    }
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(tokenFor(A));
  });
});

describe('miTokensForAccount: leftover 2FA token never authenticates another account (Codex P1)', () => {
  const tok = (email: string) => `${Buffer.from(JSON.stringify({ email, exp: 4102444800000 })).toString('base64url')}.sig`;
  it('primary token is A, leftover 2FA token is B, request names B: neither token is sent', async () => {
    const { miTokensForAccount } = await import('./authHeaders');
    localStorage.setItem('mi_beta_auth_token', tok('a@example.com'));
    localStorage.setItem('mi_beta_2fa_token', tok('b@example.com'));
    expect(miTokensForAccount('b@example.com')).toEqual({ authToken: null, twoFactorToken: null });
    // and both stay in storage (omit, never delete)
    expect(localStorage.getItem('mi_beta_2fa_token')).toBe(tok('b@example.com'));
  });
  it('no primary token: a matching 2FA-only session still works', async () => {
    const { miTokensForAccount } = await import('./authHeaders');
    localStorage.removeItem('mi_beta_auth_token');
    localStorage.setItem('mi_beta_2fa_token', tok('b@example.com'));
    expect(miTokensForAccount('b@example.com').twoFactorToken).toBe(tok('b@example.com'));
  });
  it('primary and 2FA both for A: both sent for A', async () => {
    const { miTokensForAccount } = await import('./authHeaders');
    localStorage.setItem('mi_beta_auth_token', tok('a@example.com'));
    localStorage.setItem('mi_beta_2fa_token', tok('a@example.com'));
    const r = miTokensForAccount('a@example.com');
    expect(r.authToken).toBe(tok('a@example.com'));
    expect(r.twoFactorToken).toBe(tok('a@example.com'));
  });
});
