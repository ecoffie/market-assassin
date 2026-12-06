import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

/**
 * Sign-in material (MI session tokens, 2FA code hashes, change-email + link-code hashes) is keyed by
 * TWO_FACTOR_SECRET ONLY. No ADMIN_PASSWORD, service-role key, or public-repo literal fallback
 * (Reviewer B on #3024; Release Bay HIGH task 2026-12-05). Missing secret ⇒ fail closed.
 */
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function session() { return import('@/lib/two-factor-session'); }

describe('MI session token: TWO_FACTOR_SECRET only', () => {
  it('a token MACed with the ADMIN_PASSWORD value is rejected', async () => {
    vi.stubEnv('TWO_FACTOR_SECRET', 'admin-password-value');
    const { createMIAuthSessionToken } = await session();
    const forged = createMIAuthSessionToken('victim@example.com');
    vi.stubEnv('TWO_FACTOR_SECRET', 'real-two-factor-secret');
    vi.stubEnv('ADMIN_PASSWORD', 'admin-password-value');
    const { verifyTwoFactorSessionToken } = await session();
    expect(verifyTwoFactorSessionToken(forged, 'victim@example.com').valid).toBe(false);
  });

  it('missing TWO_FACTOR_SECRET: nothing is minted and every token is rejected (no throw), even with ADMIN_PASSWORD set', async () => {
    vi.stubEnv('TWO_FACTOR_SECRET', 'real-two-factor-secret');
    const { createMIAuthSessionToken } = await session();
    const good = createMIAuthSessionToken('user@example.com');
    vi.stubEnv('TWO_FACTOR_SECRET', '');
    vi.stubEnv('ADMIN_PASSWORD', 'admin-password-value');
    const s = await session();
    expect(() => s.createMIAuthSessionToken('user@example.com')).toThrow(/TWO_FACTOR_SECRET/);
    expect(() => s.verifyTwoFactorSessionToken(good, 'user@example.com')).not.toThrow();
    expect(s.verifyTwoFactorSessionToken(good, 'user@example.com').valid).toBe(false);
  });

  it('a valid TWO_FACTOR_SECRET token still verifies (no regression)', async () => {
    vi.stubEnv('TWO_FACTOR_SECRET', 'real-two-factor-secret');
    const { createMIAuthSessionToken, verifyTwoFactorSessionToken } = await session();
    expect(verifyTwoFactorSessionToken(createMIAuthSessionToken('u@example.com'), 'u@example.com').valid).toBe(true);
  });
});

describe('routes fail closed (503) before any work when TWO_FACTOR_SECRET is missing', () => {
  const cases: Array<[string, string, string]> = [
    ['2FA request', '@/app/api/auth/two-factor/request/route', 'POST'],
    ['2FA verify', '@/app/api/auth/two-factor/verify/route', 'POST'],
    ['change-email request', '@/app/api/app/change-email/request/route', 'POST'],
    ['change-email confirm', '@/app/api/app/change-email/confirm/route', 'POST'],
    ['linked-emails request', '@/app/api/app/linked-emails/route', 'POST'],
    ['linked-emails confirm', '@/app/api/app/linked-emails/route', 'PUT'],
    ['password sign-in (mi-login)', '@/app/api/auth/mi-login/route', 'POST'],
    ['session mint (mi-session)', '@/app/api/auth/mi-session/route', 'POST'],
    ['session mint (mindy-session)', '@/app/api/auth/mindy-session/route', 'POST'],
    ['session refresh', '@/app/api/auth/refresh-mi-session/route', 'POST'],
    ['admin gov-buyer test token (before provisioning)', '@/app/api/admin/gov-buyer-test-token/route', 'GET'],
    ['admin mint test session', '@/app/api/admin/mint-test-session/route', 'GET'],
  ];
  for (const [name, mod, method] of cases) {
    it(`${name}: 503 even with ADMIN_PASSWORD and the service-role key set`, async () => {
      vi.stubEnv('TWO_FACTOR_SECRET', '');
      vi.stubEnv('ADMIN_PASSWORD', 'admin-password-value');
      vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-value');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const route = (await import(mod)) as Record<string, (r: NextRequest) => Promise<Response>>;
      const req = method === 'GET'
        ? new NextRequest('https://getmindy.ai/api/x?password=admin-password-value&email=u@example.com')
        : new NextRequest('https://getmindy.ai/api/x', {
            method, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'u@example.com', newEmail: 'n@example.com', targetEmail: 't@example.com', token: 'tok', code: '123456', password: 'pw' }),
          });
      const res = await route[method](req);
      expect(res.status).toBe(503);
      expect(fetchSpy).not.toHaveBeenCalled(); // no DB / email / auth call was made
      fetchSpy.mockRestore();
    });
  }
});

describe('access-link consume: only the session-minting destination needs the secret', () => {
  it('a briefings link 503s without TWO_FACTOR_SECRET; source keeps preference links working', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'app', 'api', 'access-links', 'consume', 'route.ts'), 'utf8');
    expect(src).toMatch(/payload\.destination === 'briefings' && !twoFactorSecret\(\)/);
    expect(src.indexOf("payload.destination === 'briefings' && !twoFactorSecret()")).toBeGreaterThan(src.indexOf('consumeAccessLink(token)'));
  });
});

describe('2FA code: issuer and verifier hash identically (no lockout)', () => {
  it('lib/mindy/two-factor-code, api/auth/two-factor/request and /verify use the same secret + formula', () => {
    const root = join(__dirname, '..', '..', '..');
    const body = (rel: string) => {
      const s = readFileSync(join(root, rel), 'utf8');
      const i = s.indexOf('function hashCode(');
      return s.slice(i, s.indexOf('\n}', i) + 2).replace(/\s+/g, ' ');
    };
    const lib = body('src/lib/mindy/two-factor-code.ts');
    expect(lib).toContain('twoFactorSecret()');
    expect(lib).toContain('`${normalizeEmail(email)}:${code}:${secret}`');
    expect(body('src/app/api/auth/two-factor/request/route.ts')).toBe(lib);
    expect(body('src/app/api/auth/two-factor/verify/route.ts')).toBe(lib);
  });
});

describe('no public-repo or password-grade fallback for sign-in secrets anywhere in src', () => {
  it('no literal "mindy-2fa" / "mindy-change-email" secret and no TWO_FACTOR_SECRET → ADMIN_PASSWORD chain', () => {
    const root = join(__dirname, '..', '..', '..');
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: root, encoding: 'utf8' })
      .split('\n').filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('auth/two-factor-secret.ts'));
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8');
      if (/['"]mindy-2fa['"]|['"]mindy-change-email['"]|['"]app-2fa['"]/.test(src)) offenders.push(`${f}: literal secret`);
      if (/TWO_FACTOR_SECRET\s*\|\|\s*process\.env\.(ADMIN_PASSWORD|SUPABASE_SERVICE_ROLE_KEY)/.test(src) && !f.endsWith('target-list/target-snapshot.ts')) offenders.push(`${f}: weak fallback chain`);
    }
    expect(offenders).toEqual([]);
  });
});
