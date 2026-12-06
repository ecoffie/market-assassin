/**
 * Mindy Learn navigation (Learn PR C, 2026-10-10): ONE "Learn" item in the existing chrome — no new nav
 * system. Desktop right cluster on every Maps page, /today and the shared public header; the Map's mobile
 * drawer; "Your Action Plan" in the account menu. All point at the existing /learn.
 *
 * ORDER IS LOAD-BEARING: Bid with confidence · Learn · Pricing. At <=1000px every header hides the FIRST
 * right-cluster link (`.zh-right a:first-child` / `.mp-head-right>a:first-child`); Learn must not be it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MP_HEADER_PRODUCT_LINKS, MP_HOW_IT_WORKS } from '@/lib/public-site/chrome';
import { ACCOUNT_MENU_HTML } from './account-menu';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const SUBPAGES = ['favorites', 'forecasts', 'market', 'proposal', 'pursuits', 'reports', 'saved', 'vault']
  .map((p) => `src/app/opportunity-map/${p}/route.ts`);

describe('desktop: Learn in the right cluster, second', () => {
  it('the Map uses the homepage top bar (no Learn link of its own)', () => {
    const s = read('src/app/opportunity-map/route.ts');
    expect(s).toContain('+ siteTopHtml()');
    expect(s).not.toMatch(/<a href="\/learn">Learn<\/a>/);
  });
  it.each([...SUBPAGES, 'src/app/today/route.ts'])('%s', (p) => {
    expect(read(p)).toContain('<a href="/bid">Bid with confidence</a>\n    <a href="/learn">Learn</a>\n    <a href="/pricing">Pricing</a>');
  });
  it('the shared public top bar has no Learn tab: How it works replaced it (2026-11-12)', () => {
    expect(MP_HEADER_PRODUCT_LINKS.map((l) => l.href)).toEqual(['/mcp/gallery', '/roadmap', '/pricing']);
    expect(MP_HOW_IT_WORKS.length).toBeGreaterThan(0);
    expect(MP_HOW_IT_WORKS.some((i) => i.href === '/learn')).toBe(false);
  });
  it('exactly one Learn item per header (no duplicate entry points)', () => {
    for (const p of [...SUBPAGES, 'src/app/today/route.ts']) {
      const s = read(p);
      const desktop = (s.match(/<a href="\/learn">Learn<\/a>/g) || []).length;
      expect(desktop, p).toBe(1);
    }
  });
});

describe('mobile', () => {
  it('the Map drawer has Learn next to Pricing / Bid with confidence', () => {
    const s = read('src/app/opportunity-map/route.ts');
    expect(s).toMatch(/<a href="\/learn"><svg[^']*<\/svg>Learn<\/a>'\n\s*\+\s+'<a href="\/pricing"><svg/);
  });
});

describe('account menu', () => {
  // Owner, 2026-12-03: the account menu is exactly five items; "Your Action Plan" (/learn) left it.
  // Learn stays reachable from the Map drawer and the site nav (pinned above).
  it('no longer lists "Your Action Plan" (/learn)', () => {
    expect(ACCOUNT_MENU_HTML).not.toContain('href="/learn"');
    expect(ACCOUNT_MENU_HTML).not.toContain('Your Action Plan');
  });
});
