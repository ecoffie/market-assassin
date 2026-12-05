/**
 * Regression guard for the onboarding "Complete Setup" → "Invalid two-factor session" bug (Eric, 2026-12-05;
 * fixed in #3010, regression test requested by review).
 *
 * The manual-mode final save POSTs /api/mindy/profile (= /api/app/profile), gated by requireMIAuthSession. It
 * used to send ONLY `Authorization: Bearer <Supabase JWT>`. getTwoFactorTokenFromRequest falls back to the
 * Bearer; a JWT's three dot parts split into a non-empty payload and signature, the HMAC fails → 401 "Invalid
 * two-factor session". #3010 sends the MI session via the page's accountHeaders (getMIApiHeaders minus Coach
 * Mode's x-active-workspace) after ensureMIToken().
 *
 * (1) reproduces the server answer for the old request shape;
 * (2) runs the page's REAL accountHeaders (transpiled from page.tsx) and proves its output carries
 *     x-mi-auth-token, passes the same gate, and never carries x-active-workspace;
 * (3) pins both /api/mindy/profile saves to those headers, and the manual save to mint the token first.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { transformSync } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

const EMAIL = 'new.customer@example.com';
const SUPABASE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIiwiZW1haWwiOiJuZXcuY3VzdG9tZXJAZXhhbXBsZS5jb20ifQ.c2lnbmF0dXJl';
const PAGE = readFileSync(path.join(process.cwd(), 'src/app/app/onboarding/page.tsx'), 'utf8');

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

/** The page's module-level `const accountHeaders = (...) => {...};`, transpiled and run with the real getMIApiHeaders. */
function pageAccountHeaders(): (email?: string | null, init?: HeadersInit) => Headers {
  const start = PAGE.indexOf('const accountHeaders =');
  if (start < 0) throw new Error('accountHeaders not found in onboarding/page.tsx');
  let depth = 0; let end = -1;
  for (let i = PAGE.indexOf('{', start); i < PAGE.length; i++) {
    if (PAGE[i] === '{') depth++;
    else if (PAGE[i] === '}' && --depth === 0) { end = i + 1; break; }
  }
  const js = transformSync(`${PAGE.slice(start, end)};\nreturn accountHeaders;`, { loader: 'ts' }).code;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function('getMIApiHeaders', js)(getMIApiHeaders);
}

describe('the /api/mindy/profile gate (requireMIAuthSession)', () => {
  it('REPRODUCES the bug: a Supabase-JWT-only Bearer is answered 401 "Invalid two-factor session"', async () => {
    const gate = requireMIAuthSession(post({ 'Content-Type': 'application/json', Authorization: `Bearer ${SUPABASE_JWT}` }), EMAIL);
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(401);
      expect((await gate.response.json()).error).toBe('Invalid two-factor session');
    }
  });
});

describe("the page's accountHeaders (used by both Complete Setup saves)", () => {
  it('carries x-mi-auth-token, which passes the gate even with the Supabase Bearer present', () => {
    const accountHeaders = pageAccountHeaders();
    const headers = withBrowserStorage({ mi_beta_auth_token: mintMI(EMAIL) }, () =>
      accountHeaders(EMAIL, { 'Content-Type': 'application/json', Authorization: `Bearer ${SUPABASE_JWT}` }));
    expect(headers.get('x-mi-auth-token')).toBeTruthy();
    expect(requireMIAuthSession(post(headers), EMAIL).ok).toBe(true);
  });

  it('never sends x-active-workspace, even with a Coach Mode client active for this account', () => {
    const accountHeaders = pageAccountHeaders();
    const storage = {
      mi_beta_auth_token: mintMI(EMAIL),
      mindy_active_workspace: 'ws_client_123',
      mindy_active_workspace_owner: EMAIL,
    };
    // Sanity: the shared helper WOULD forward it, so the strip is load-bearing.
    expect(withBrowserStorage(storage, () => getMIApiHeaders(EMAIL)).get('x-active-workspace')).toBe('ws_client_123');
    expect(withBrowserStorage(storage, () => accountHeaders(EMAIL)).get('x-active-workspace')).toBeNull();
  });
});

describe('onboarding page: both /api/mindy/profile saves use the account MI headers', () => {
  const sites = (() => {
    const out: string[] = [];
    const re = /[^d]fetch\(\s*'\/api\/mindy\/profile'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(PAGE))) out.push(PAGE.slice(m.index, m.index + 300));
    return out;
  })();

  it('there are two saves (auto/UEI and manual Complete Setup) and each sends accountSaveHeaders', () => {
    expect(sites).toHaveLength(2);
    for (const s of sites) expect(s).toContain('headers: accountSaveHeaders(');
    expect(PAGE).toMatch(/const accountSaveHeaders = \(init: HeadersInit\) => accountHeaders\(email, init\);/);
  });

  it('the manual Complete Setup save (alertFrequency: frequency) mints the MI token right before it', () => {
    const at = PAGE.indexOf('alertFrequency: frequency,');
    expect(at).toBeGreaterThan(0);
    const before = PAGE.slice(Math.max(0, at - 2000), at);
    const call = before.lastIndexOf("fetch('/api/mindy/profile'");
    expect(call).toBeGreaterThan(-1);
    expect(before.slice(Math.max(0, call - 120), call)).toContain('await ensureMIToken();');
  });
});
