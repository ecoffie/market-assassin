/**
 * /app?panel=micc-mrr opened nothing (Claude Local, 2026-11-28): the panel lives on its own route
 * (/app/market-research), so /app never rendered it. A panel param naming such a panel redirects to its route.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dedicatedRouteForPanelParam } from './nav-groups';
import { KNOWN_PANELS } from '@/lib/app/known-panels';

const known = KNOWN_PANELS as ReadonlySet<string>;

describe('dedicatedRouteForPanelParam', () => {
  it('micc-mrr (KO research workspace) goes to /app/market-research', () => {
    expect(dedicatedRouteForPanelParam('micc-mrr', known)).toBe('/app/market-research');
  });
  it('an in-app panel keeps today\'s handling, even if it also has a page link', () => {
    expect(known.has('market-intel')).toBe(true);
    expect(dedicatedRouteForPanelParam('market-intel', known)).toBeNull();
    expect(dedicatedRouteForPanelParam('chat', known)).toBeNull();
  });
  it('unknown, empty or prototype-pollution ids never redirect', () => {
    for (const v of [null, undefined, '', 'admin', '__proto__', 'constructor', 'https://evil.example', '//evil.example']) {
      expect(dedicatedRouteForPanelParam(v as string | null, known)).toBeNull();
    }
  });
  it('the /app page applies it before the in-app panel lookup', () => {
    const page = readFileSync(path.resolve(__dirname, '../../app/app/page.tsx'), 'utf8');
    const redirect = page.indexOf('dedicatedRouteForPanelParam(panelParam');
    expect(redirect).toBeGreaterThan(0);
    expect(redirect).toBeLessThan(page.indexOf('KNOWN_PANELS.has(panelParam as AppPanel) || isTodayPanelParam'));
    expect(page).toMatch(/window\.location\.replace\(dedicatedRoute\)/);
  });
});
