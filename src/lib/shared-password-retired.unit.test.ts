/**
 * Shared-password access is retired (replaces #1679).
 *
 * /api/verify-ma-password and /api/verify-recompete-password compared a request body against a
 * shared password with a hard-coded fallback committed to this public repo, and on a match set a
 * one-year cookie whose value was the literal `authorized-user`: one anonymous identity for
 * everyone who held the password. This pins that:
 *   - both routes are gone and nothing in src/ calls them;
 *   - the /recompete page has no password form, and a cached unlock without an email no longer
 *     opens the tool;
 *   - getEmailFromRequest accepts only email-shaped values (cookie and body);
 *   - the /federal-market-assassin proxy gate rejects a non-email cookie.
 * The password values themselves are deliberately not named here.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { getEmailFromRequest } from './api-auth';
import { proxy } from '../proxy';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|html)$/.test(name) && !name.endsWith('shared-password-retired.unit.test.ts')) out.push(p);
  }
  return out;
}

const req = (url: string, cookie?: string) =>
  new NextRequest(url, cookie ? { headers: { cookie } } : undefined);

describe('shared-password routes are retired', () => {
  it('both route directories are deleted', () => {
    expect(existsSync(join(root, 'src/app/api/verify-ma-password'))).toBe(false);
    expect(existsSync(join(root, 'src/app/api/verify-recompete-password'))).toBe(false);
  });

  it('nothing in src/ or public/ calls them', () => {
    const hits = [...walk(join(root, 'src')), ...walk(join(root, 'public'))]
      .filter((f) => /verify-(ma|recompete)-password/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('no source file writes the anonymous authorized-user identity', () => {
    const hits = walk(join(root, 'src')).filter((f) => /cookies\.set\([^)]*['"`]authorized-user['"`]/.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('/recompete has no password form, and only an email-verified cached unlock opens the tool', () => {
    const page = read('src/app/recompete/page.tsx');
    expect(page).not.toMatch(/handlePasswordSubmit|setPassword|accessMethod|type="password"|Enter password/);
    expect(page).toMatch(/typeof data\.email === 'string' && data\.email\.includes\('@'\)/);
    expect(page).toMatch(/localStorage\.removeItem\('recompeteAccess'\)/);
  });
});

describe('getEmailFromRequest accepts only email-shaped values', () => {
  it('rejects the retired authorized-user cookie and a non-email body value', () => {
    expect(getEmailFromRequest(req('https://x.test/api', 'ma_access_email=authorized-user'))).toBeNull();
    expect(getEmailFromRequest(req('https://x.test/api'), { userEmail: 'authorized-user' })).toBeNull();
    expect(getEmailFromRequest(req('https://x.test/api'), { userEmail: 42 as unknown as string })).toBeNull();
  });

  it('still accepts a real email, normalized', () => {
    expect(getEmailFromRequest(req('https://x.test/api', 'ma_access_email=Buyer@Example.com'))).toBe('buyer@example.com');
    expect(getEmailFromRequest(req('https://x.test/api'), { userEmail: ' Buyer@Example.com ' })).toBe('buyer@example.com');
  });
});

describe('/federal-market-assassin proxy gate', () => {
  const location = (cookie?: string) => proxy(req('https://x.test/federal-market-assassin', cookie)).headers.get('location');

  it('redirects a visitor holding the retired authorized-user cookie (it used to pass)', () => {
    expect(location('ma_access_email=authorized-user')).toBe('https://x.test/market-assassin-locked');
  });

  it('redirects with no cookie or any non-email value', () => {
    expect(location()).toBe('https://x.test/market-assassin-locked');
    expect(location('ma_access_email=x')).toBe('https://x.test/market-assassin-locked');
  });

  it('lets an email cookie through (legitimate setters write the buyer email)', () => {
    expect(location('ma_access_email=buyer%40example.com')).toBeNull();
  });
});
