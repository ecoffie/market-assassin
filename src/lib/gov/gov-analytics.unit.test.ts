import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GOV_ATTRIBUTION_JS, govAnalyticsHead } from './gov-analytics';
import { govPage } from './shell';
import { staticEntries } from '@/lib/seo/sitemap-sections';

function runAttribution(url: string, referrer = '', stored: string | null = null) {
  const store = new Map<string, string>(stored ? [['gca_attribution', stored]] : []);
  const cookies: string[] = [];
  const u = new URL(url);
  const location = { href: u.href, pathname: u.pathname, search: u.search, hostname: u.hostname, protocol: u.protocol };
  const document = { referrer, set cookie(v: string) { cookies.push(v); } };
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  new Function('location', 'document', 'localStorage', GOV_ATTRIBUTION_JS)(location, document, localStorage);
  return { state: JSON.parse(store.get('gca_attribution') ?? 'null'), cookies };
}

describe('gov route pages: first-party attribution (AttributionTracker twin)', () => {
  it('writes the same gca_attr cookie and gca_attribution state for a NAPEX-style visit', () => {
    const { state, cookies } = runAttribution('https://getmindy.ai/gov/apex?source=napex2026&utm_source=napex&utm_campaign=booth');
    expect(state.visit_count).toBe(1);
    expect(state.first_touch).toMatchObject({ path: '/gov/apex?source=napex2026&utm_source=napex&utm_campaign=booth', utm_source: 'napex', utm_campaign: 'booth', referrer: '' });
    expect(state.last_touch).toEqual(state.first_touch);
    expect(cookies[0]).toMatch(/^gca_attr=.+; Path=\/; Max-Age=7776000; SameSite=Lax; Secure$/);
    expect(JSON.parse(decodeURIComponent(cookies[0].split(';')[0].slice('gca_attr='.length)))).toEqual(state);
  });

  it('keeps the first touch and counts visits; a referral and a direct visit classify like the tracker', () => {
    const first = runAttribution('https://getmindy.ai/gov', 'https://www.google.com/search?q=x');
    expect(first.state.first_touch).toMatchObject({ utm_source: 'google.com', utm_medium: 'referral' });
    const second = runAttribution('https://getmindy.ai/pilot', '', JSON.stringify(first.state));
    expect(second.state.visit_count).toBe(2);
    expect(second.state.first_touch).toEqual(first.state.first_touch);
    expect(second.state.last_touch).toMatchObject({ path: '/pilot', utm_source: 'direct', utm_medium: 'none' });
  });

  it('never throws when storage is unavailable', () => {
    expect(() => new Function('location', 'document', 'localStorage', GOV_ATTRIBUTION_JS)(
      { href: 'https://getmindy.ai/gov', pathname: '/gov', search: '', hostname: 'getmindy.ai', protocol: 'https:' },
      { referrer: '', set cookie(_v: string) { throw new Error('blocked'); } },
      { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } },
    )).not.toThrow();
  });

  it('pins the shape to AttributionTracker (same keys, cookie, storage key, max age)', () => {
    const tracker = readFileSync(join(process.cwd(), 'src/components/AttributionTracker.tsx'), 'utf8');
    for (const token of ['"gca_attr"', '"gca_attribution"', '90 * 24 * 60 * 60', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'msclkid']) {
      expect(tracker).toContain(token);
    }
    expect(90 * 24 * 60 * 60).toBe(7776000);
  });
});

describe('gov route pages: GA4 tag', () => {
  it('env-gated: nothing without an id', () => {
    expect(govAnalyticsHead({} as NodeJS.ProcessEnv)).toBe('');
  });
  it('one gtag.js load for GA4 + Ads, configs for each', () => {
    const h = govAnalyticsHead({ NEXT_PUBLIC_GA_ID: 'G-TEST123', NEXT_PUBLIC_GOOGLE_ADS_ID: 'AW-999' } as unknown as NodeJS.ProcessEnv);
    expect(h.match(/gtag\/js\?id=/g)).toHaveLength(1);
    expect(h).toContain("gtag('config','G-TEST123'");
    expect(h).toContain("gtag('config','AW-999')");
  });
  it('refuses a malformed id (no script injection through env)', () => {
    expect(govAnalyticsHead({ NEXT_PUBLIC_GA_ID: "G-1');alert(1);//" } as unknown as NodeJS.ProcessEnv)).toBe('');
  });
  it('govPage carries the attribution script', () => {
    const html = govPage({ title: 't', description: 'd', active: 'gov', body: '<p>x</p>' });
    expect(html).toContain('gca_attribution');
  });
});

describe('gov route pages: canonical + sitemap', () => {
  it.each([['gov', '/gov'], ['gov/apex', '/gov/apex'], ['pilot', '/pilot'], ['institute', '/institute'], ['institute/evidence', '/institute/evidence']])(
    '%s has a self-referencing canonical', (route, url) => {
      expect(readFileSync(join(process.cwd(), 'src/app', route, 'route.ts'), 'utf8')).toContain(`canonical: 'https://getmindy.ai${url}'`);
    });
  it('/gov, /gov/apex, /pilot and /institute are in the sitemap', () => {
    const urls = staticEntries().map((e) => new URL(e.url).pathname);
    for (const p of ['/gov', '/gov/apex', '/pilot', '/institute']) expect(urls).toContain(p);
  });
});
