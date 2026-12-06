import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';
import { staticEntries } from './sitemap-sections';
import { TRUST_URL_ALIASES, trustAliasRedirects } from './trust-alias-redirects';

type Redirect = { source: string; destination: string; permanent?: boolean; has?: unknown };
const page = (route: string) => join(process.cwd(), 'src/app', route, 'page.tsx');

describe('the data-trust pages are public at /trust', () => {
  it('old and short URLs redirect to the public pages', () => {
    expect(TRUST_URL_ALIASES).toEqual({
      '/app/trust': '/trust',
      '/app/trust/enterprise': '/trust/enterprise',
      '/security': '/trust',
    });
  });

  it('every redirect is temporary (307) and not host-scoped (the old pages are gone on every host)', () => {
    const redirects = trustAliasRedirects();
    expect(redirects).toHaveLength(3);
    expect(redirects.every((r) => r.permanent === false)).toBe(true);
    expect(redirects.every((r) => !('has' in r))).toBe(true);
  });

  it('is wired into next.config redirects(), with no redirect loop', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    for (const [source, destination] of Object.entries(TRUST_URL_ALIASES)) {
      const hit = list.find((r) => r.source === source);
      expect(hit?.destination).toBe(destination);
      expect(hit?.permanent).toBe(false);
    }
    for (const target of ['/trust', '/trust/enterprise']) {
      expect(list.find((r) => r.source === target)).toBeUndefined();
    }
  });

  it('the public pages exist and the old /app/trust pages are gone', () => {
    expect(existsSync(page('trust'))).toBe(true);
    expect(existsSync(page('trust/enterprise'))).toBe(true);
    expect(existsSync(page('app/trust'))).toBe(false);
    expect(existsSync(page('app/trust/enterprise'))).toBe(false);
  });

  it('both pages use the public-site shell and declare their canonical URL', () => {
    for (const [route, canonical] of [['trust', '/trust'], ['trust/enterprise', '/trust/enterprise']]) {
      const src = readFileSync(page(route), 'utf8');
      expect(src).toContain("import PublicShell from '@/components/public-site/PublicShell'");
      expect(src).toContain(`alternates: { canonical: '${canonical}' }`);
      expect(src).not.toMatch(/bg-ground-deep|text-slate-|emerald-/);
    }
  });

  it('both pages are in the static sitemap', () => {
    const urls = staticEntries().map((e) => new URL(e.url).pathname);
    expect(urls).toContain('/trust');
    expect(urls).toContain('/trust/enterprise');
  });

  it('robots.txt still blocks /app/ but not /trust', () => {
    const robots = readFileSync(join(process.cwd(), 'src/app/robots.ts'), 'utf8');
    expect(robots).toContain("'/app/'");
    expect(robots).not.toMatch(/'\/trust/);
  });

  it('no internal link still points at /app/trust', () => {
    for (const f of ['src/components/app/panels/VaultPanel.tsx', 'src/lib/ask-mindy/help-answers.ts', 'src/app/trust/page.tsx', 'src/app/trust/enterprise/page.tsx']) {
      // Links and route strings only (comments may name the old URL).
      expect(readFileSync(join(process.cwd(), f), 'utf8')).not.toMatch(/href="\/app\/trust|['`(]\/app\/trust|getmindy\.ai\/app\/trust/);
    }
  });
});
