import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodePendingNext, oauthOnboardingRedirect, onboardingRedirectPath, PENDING_NEXT_TTL_MS, readPendingNext, signInHref, signInReturnPath } from './sign-in-return';

describe('signInReturnPath — password / email-code sign-in returns to a SAFE next only', () => {
  it('a Learn tutorial is preserved exactly', () => {
    expect(signInReturnPath('/learn/find-your-buyers')).toBe('/learn/find-your-buyers');
    expect(signInReturnPath('/welcome/company?next=/learn')).toBe('/welcome/company?next=/learn');
  });
  it.each([
    'https://evil.com', '//evil.com', '/\\evil.com', '/\nevil', 'javascript:alert(1)',
    '/app', '/app/onboarding', '/briefings', '', null, undefined,
  ])('rejects %s → stay on /app (null)', (raw) => {
    expect(signInReturnPath(raw as string | null | undefined)).toBeNull();
  });
});

describe('signInHref — the one sign-in link builder', () => {
  it('carries a safe next', () => {
    expect(signInHref('/learn/find-your-buyers')).toBe('/app?next=%2Flearn%2Ffind-your-buyers');
  });
  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', '/app/x', null])('drops %s', (raw) => {
    expect(signInHref(raw as string | null)).toBe('/app');
  });
});

describe('oauthOnboardingRedirect — Google/Microsoft carry next only when safeNext accepts it', () => {
  const O = 'https://getmindy.ai';
  it('keeps a tutorial', () => {
    expect(oauthOnboardingRedirect(O, '/learn/find-your-buyers')).toBe(`${O}/app/onboarding?next=%2Flearn%2Ffind-your-buyers`);
  });
  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', null])('drops %s', (raw) => {
    expect(oauthOnboardingRedirect(O, raw as string | null)).toBe(`${O}/app/onboarding`);
  });
});

describe('/app wires the return for every sign-in method', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
  it('password sign-in and the email-code (2FA) verify both return to next after loading the profile', () => {
    // Since the auth-outage work (2026-12-05) each handler's profile load carries the sign-in
    // generation and the return is skipped only when a NEWER sign-in/out superseded the load.
    const afterLoad = /if \(await loadUserProfile\(normalizedEmail, \{ generation: authGenerationRef\.current \}\) === 'superseded'\) return;\n\s*returnToNextAfterSignIn\(\);/g;
    expect((src.match(afterLoad) || []).length).toBe(2);
    // ...and it is exactly one in EACH handler, not two in one of them.
    const password = src.slice(src.indexOf('const loginWithPassword = useCallback('), src.indexOf('const verifyTwoFactorCode = async'));
    const twoFactorStart = src.indexOf('const verifyTwoFactorCode = async');
    const twoFactor = src.slice(twoFactorStart, src.indexOf('\n  };\n', twoFactorStart));
    expect(password.length).toBeGreaterThan(0);
    expect(twoFactor.length).toBeGreaterThan(0);
    expect((password.match(afterLoad) || []).length).toBe(1);
    expect((twoFactor.match(afterLoad) || []).length).toBe(1);
  });
  it('the onboarding redirect wins over next', () => {
    expect(src).toMatch(/leavingForOnboardingRef\.current = true;\n\s*window\.location\.href = onboardingRedirectPath\(returnPath\);/);
    expect(src).toContain('leavingForOnboardingRef.current) return;');
  });
  it('OAuth uses the shared guard, not the old inline startsWith check', () => {
    expect(src).toContain('oauthOnboardingRedirect(window.location.origin');
    expect(src).not.toContain("raw.startsWith('/') && !raw.startsWith('//')");
  });
});

// Review (2026-10-25): try to get an off-site destination past the guard. The oracle is the WHATWG
// URL parser — the same one `location.href = x` uses — so a trick it normalises (it STRIPS tab/CR/LF,
// which would turn "/\t/evil.com" into "//evil.com") is caught here even if a string check missed it.
describe('redirect guard cannot be bypassed', () => {
  const ORIGIN = 'https://getmindy.ai';
  const attacks = [
    '//evil.com', '///evil.com', '/\\evil.com', '\\/evil.com', '/\\/evil.com', ' //evil.com', '\t//evil.com',
    '/\t/evil.com', '/\n/evil.com', '/\r/evil.com', '/\u0000/evil.com', '/\u007f/evil.com',
    'https://evil.com', 'HTTPS://evil.com', 'http:/evil.com', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)',
    'data:text/html,x', '//evil.com@getmindy.ai', '/.//evil.com', '/%2F%2Fevil.com', '/%5Cevil.com',
    '/　/evil.com', '/／/evil.com', '/learn/../..//evil.com', '/@evil.com', 'evil.com', '#//evil.com',
  ];
  it.each(attacks)('%j never leaves getmindy.ai (return path, sign-in link, OAuth, magic-link memory)', (raw) => {
    const dest = signInReturnPath(raw);
    if (dest !== null) expect(new URL(dest, ORIGIN).origin).toBe(ORIGIN);
    const href = signInHref(raw);
    expect(new URL(href, ORIGIN).origin).toBe(ORIGIN);
    const carried = new URL(href, ORIGIN).searchParams.get('next');
    if (carried !== null) expect(new URL(carried, ORIGIN).origin).toBe(ORIGIN);
    const oauthNext = new URL(oauthOnboardingRedirect(ORIGIN, raw)).searchParams.get('next');
    if (oauthNext !== null) expect(new URL(oauthNext, ORIGIN).origin).toBe(ORIGIN);
    const pending = readPendingNext(JSON.stringify({ next: raw, at: 1000 }), 2000);
    if (pending !== null) expect(new URL(pending, ORIGIN).origin).toBe(ORIGIN);
  });
  it('the classic tab/newline smuggle is rejected outright, not just neutralised', () => {
    for (const raw of ['/\t/evil.com', '/\n/evil.com', '/\r/evil.com']) expect(signInReturnPath(raw)).toBeNull();
  });
});

describe('magic link: destination remembered in this browser only', () => {
  it('stores a safe next and reads it back once within the hour', () => {
    const v = encodePendingNext('/learn/should-i-bid', 1000)!;
    expect(readPendingNext(v, 1000 + 59 * 60 * 1000)).toBe('/learn/should-i-bid');
  });
  it('expires after the hour, rejects future stamps and junk', () => {
    const v = encodePendingNext('/learn/should-i-bid', 1000)!;
    expect(readPendingNext(v, 1000 + PENDING_NEXT_TTL_MS + 1)).toBeNull();
    expect(readPendingNext(JSON.stringify({ next: '/learn/x', at: 5000 }), 1000)).toBeNull();
    for (const junk of ['', 'not json', '{"next":5,"at":1}', '{"at":1}', 'null']) expect(readPendingNext(junk, 2)).toBeNull();
  });
  it('never stores an unsafe next, and re-validates a tampered stored value', () => {
    expect(encodePendingNext('//evil.com', 1)).toBeNull();
    expect(encodePendingNext('/app', 1)).toBeNull();
    expect(readPendingNext(JSON.stringify({ next: '//evil.com', at: 1 }), 2)).toBeNull();
  });
  it('/app stores it when the link is requested and only the magic-link landing reads it', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
    expect(src).toContain('localStorage.setItem(PENDING_NEXT_KEY, pendingNext)');
    // The ONE place that asks for the remembered destination is the magic-link completion step,
    // and it bails unless the sign-in is a magic-link landing. Since the auth-outage work it is a
    // function (completeSignIn) shared by the mount bootstrap and the SIGNED_IN callback.
    expect(src).toMatch(/const completeSignIn = \(ctx: SignInContext\) => \{\n\s*if \(!ctx\.fromMagicLink \|\| typeof window === 'undefined'\) return;\n\s*window\.history\.replaceState\(null, '', `\$\{window\.location\.pathname\}\$\{window\.location\.search\}`\);\n\s*returnToNextAfterSignIn\(\{ fromMagicLink: true \}\);/);
    expect((src.match(/returnToNextAfterSignIn\(\{ fromMagicLink: true \}\)/g) || []).length).toBe(1);
    // Every other return (password, 2FA) asks WITHOUT the magic-link flag.
    const calls = src.match(/returnToNextAfterSignIn\([^)]*\)/g) || [];
    expect(calls.filter((c) => c !== 'returnToNextAfterSignIn()' && c !== 'returnToNextAfterSignIn({ fromMagicLink: true })')).toEqual([]);
    // The read itself is gated on that flag.
    expect(src).toContain('pending = opts.fromMagicLink ? readPendingNext(localStorage.getItem(PENDING_NEXT_KEY), Date.now()) : null;');
    // Only magic-link landings carry the flag into completeSignIn: the #access_token landing
    // (decided once from the URL) and the Supabase SIGNED_IN callback.
    expect(src).toContain("const magicLinkLanding = typeof window !== 'undefined' && window.location.hash.includes('access_token');");
    expect((src.match(/fromMagicLink: true/g) || []).length).toBe(2); // completeSignIn + the SIGNED_IN callback
    expect(src).toMatch(/bumpAuthGeneration\(\);\n\s*await guardedBootstrap\(\{ fromMagicLink: true \}\);/);
    expect(src).toContain('localStorage.removeItem(PENDING_NEXT_KEY)');
  });
});

describe('a new account keeps its destination through /welcome (onboarding)', () => {
  it('carries the tutorial; none → bare /welcome', () => {
    expect(onboardingRedirectPath('/learn/should-i-bid')).toBe('/welcome?next=%2Flearn%2Fshould-i-bid');
    expect(onboardingRedirectPath(null)).toBe('/welcome');
  });
  it('/app passes the URL next, or the magic link\'s remembered one, into the /welcome redirect', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/app/page.tsx'), 'utf8');
    expect(src).toContain('window.location.href = onboardingRedirectPath(returnPath);');
    expect(src).not.toMatch(/window\.location\.href = WELCOME_PATH;/);
    expect(src).toMatch(/!returnPath && window\.location\.hash\.includes\('access_token'\)/);
  });
  it('/welcome forwards it: the map link and company setup both return to a safe next', () => {
    const w = readFileSync(join(process.cwd(), 'src/app/welcome/page.tsx'), 'utf8');
    expect(w).toContain("const mapHref = raw ? safeNext(raw, '/opportunity-map') : '/opportunity-map';");
    expect(w).toContain("c.href === '/welcome/company' ? `${c.href}${carry}`");
  });
});
