/**
 * Onboarding "Complete Setup" → "Invalid two-factor session" (Eric, 2026-12-05).
 *
 * The manual-mode final save POSTs /api/mindy/profile (= /api/app/profile), which is gated by
 * requireMIAuthSession. The page sent a raw fetch with ONLY `Authorization: Bearer <Supabase JWT>`, no
 * x-mi-auth-token. getTwoFactorTokenFromRequest then falls back to the Bearer value; a JWT has three dot parts, so
 * it splits into a non-empty "payload" and "signature", fails the HMAC and the route answers 401 "Invalid
 * two-factor session". Every manual-mode completion failed this way.
 *
 * (1) reproduces the server answer for the old request shape and proves the request built by the page's real
 *     header helper (getMIApiHeaders → x-mi-auth-token) passes the same gate;
 * (2) pins the page: every /api/mindy/profile save carries the MI session, and Complete Setup mints it first.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

const EMAIL = 'new.customer@example.com';
// A Supabase access token is a three-part JWT.
const SUPABASE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIiwiZW1haWwiOiJuZXcuY3VzdG9tZXJAZXhhbXBsZS5jb20ifQ.c2lnbmF0dXJl';

let mintMI: (email: string) => string;
let requireMIAuthSession: typeof import('@/lib/two-factor-session').requireMIAuthSession;
let getMIApiHeaders: typeof import('@/components/app/authHeaders').getMIApiHeaders;
beforeAll(async () => {
  process.env.TWO_FACTOR_SECRET = 'test-two-factor-secret-for-unit-tests';
  const tfs = await import('@/lib/two-factor-session');
  mintMI = tfs.createMIAuthSessionToken;
  requireMIAuthSession = tfs.requireMIAuthSession;
  getMIApiHeaders = (await import('@/components/app/authHeaders')).getMIApiHeaders;
});

function withBrowserStorage<T>(items: Record<string, string>, fn: () => T): T {
  const store = new Map(Object.entries(items));
  const g = globalThis as unknown as { window?: unknown; localStorage?: unknown };
  const prevWindow = g.window; const prevLs = g.localStorage;
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  g.window = { localStorage }; g.localStorage = localStorage;
  try { return fn(); } finally { g.window = prevWindow; g.localStorage = prevLs; }
}
const post = (headers: HeadersInit) => new NextRequest('http://localhost/api/mindy/profile', { method: 'POST', headers });

describe('the /api/mindy/profile gate (requireMIAuthSession)', () => {
  it('REPRODUCES the bug: a Supabase-JWT-only Bearer is answered 401 "Invalid two-factor session"', async () => {
    const gate = requireMIAuthSession(post({ 'Content-Type': 'application/json', Authorization: `Bearer ${SUPABASE_JWT}` }), EMAIL);
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(401);
      expect((await gate.response.json()).error).toBe('Invalid two-factor session');
    }
  });

  it('the page header helper adds x-mi-auth-token, which wins over the Bearer and passes the gate', () => {
    const headers = withBrowserStorage({ mi_beta_auth_token: mintMI(EMAIL) }, () =>
      getMIApiHeaders(EMAIL, { 'Content-Type': 'application/json', Authorization: `Bearer ${SUPABASE_JWT}` }));
    expect(headers.get('x-mi-auth-token')).toBeTruthy();
    expect(requireMIAuthSession(post(headers), EMAIL).ok).toBe(true);
  });
});

describe('onboarding page: Complete Setup carries the MI session', () => {
  const PAGE = readFileSync(path.join(process.cwd(), 'src/app/app/onboarding/page.tsx'), 'utf8');

  it('no /api/mindy/profile save is a raw fetch without the MI session headers', () => {
    const re = /[^d]fetch\(\s*'\/api\/mindy\/profile'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(PAGE))) {
      expect(PAGE.slice(m.index, m.index + 250)).toContain('getMIApiHeaders(');
    }
  });

  it('every onboardingComplete save carries the MI session (authedFetch or getMIApiHeaders)', () => {
    const re = /onboardingComplete: true/g;
    let m: RegExpExecArray | null; let n = 0;
    while ((m = re.exec(PAGE))) {
      n++;
      const before = PAGE.slice(Math.max(0, m.index - 3000), m.index);
      const call = Math.max(before.lastIndexOf("authedFetch('/api/mindy/profile'"), before.lastIndexOf("fetch('/api/mindy/profile'"));
      expect(call).toBeGreaterThan(-1);
      const site = before.slice(call, call + 250);
      expect(site.startsWith('authedFetch(') || site.includes('getMIApiHeaders(')).toBe(true);
    }
    expect(n).toBeGreaterThanOrEqual(2);
  });

  it('the manual-mode Complete Setup save (alertFrequency: frequency) mints the MI token first and uses authedFetch', () => {
    const at = PAGE.indexOf('alertFrequency: frequency,');
    expect(at).toBeGreaterThan(0);
    const before = PAGE.slice(Math.max(0, at - 1500), at);
    const call = before.lastIndexOf("authedFetch('/api/mindy/profile'");
    expect(call).toBeGreaterThan(-1);
    expect(before.slice(0, call)).toContain('await ensureMIToken();');
  });
});
