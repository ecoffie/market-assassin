/**
 * The sitemap and the robots tag may never disagree (2026-12-24).
 *
 * Before this, the contractor sitemap listed a contracts page that answered `noindex`, because each side
 * applied its own rule. Now both read src/lib/seo/index-list.ts, and this test asks the REAL metadata of
 * the real pages: every URL in /sitemap-priority.xml is indexable, and a page of a held family that is
 * not in it is held from Google and only from Google.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@vercel/kv', () => ({ kv: { get: async () => null, mget: async (...k: string[]) => k.map(() => null), set: async () => null } }));
vi.mock('@/lib/seo/contractor-page-data', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/contractor-page-data')>()),
  resolveContractorForPage: async (slug: string) => ({
    kind: 'found', liveBq: false,
    recipient: { rollup_uei: 'U1', rollup_name: slug, canonical_slug: slug, child_ueis: ['U1'], total_obligated: 9e9, award_count: 900, distinct_agency_count: 9 },
  }),
  loadContractsPage: async () => ({ kind: 'ok', total: 120, rows: [] }),
}));
vi.mock('@/lib/seo/forecast-pages', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/forecast-pages')>()),
  getForecastById: async (id: string) => ({ forecast: { title: 'Road repair', sourceAgency: 'DOT' }, indexability: { indexable: true }, canonicalSlug: `road-repair-${id}` }),
}));
vi.mock('@/lib/seo/offices', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/offices')>()),
  getOfficePageData: async (dodaac: string) => ({ dodaac, name: 'LA District', agency: 'Department of Defense', openCount: 3, activeNotices: 9, contacts: { count: 1, capped: false }, indexable: true }),
  getOfficeHubEntries: async () => [],
}));
vi.mock('@/lib/seo/opportunities', async (orig) => ({
  ...(await orig<typeof import('@/lib/seo/opportunities')>()),
  getOpportunityBySlug: async () => ({ title: 'Road repair', noticeId: 'n1', department: 'DOT', responseDeadline: null }),
}));

import { priorityEntries } from './priority-sitemap';
import { GOOGLE_HOLD, googleRobots, isHeldFromGoogle, LISTED_CONTRACTORS, LISTED_CONTRACTOR_PATHS } from './index-list';
import { SITEMAP_CHILDREN } from './sitemap-sections';

const APP = join(process.cwd(), 'src/app');
const listed = priorityEntries().map((e) => new URL(e.url).pathname);

type Params = Record<string, string | string[]>;

/** The app-router folder that serves a path, with its params: static segments win over dynamic ones. */
function routeOf(path: string): { dir: string; chain: string[]; params: Params } | null {
  const walk = (dir: string, segs: string[], chain: string[], params: Params): ReturnType<typeof routeOf> => {
    if (segs.length === 0) {
      if (existsSync(join(dir, 'page.tsx')) || existsSync(join(dir, 'route.ts'))) return { dir, chain, params };
      const opt = readdirSync(dir).find((d) => d.startsWith('[[...'));
      return opt ? { dir: join(dir, opt), chain: [...chain, join(dir, opt)], params } : null;
    }
    const [s, ...rest] = segs;
    const names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const pick = names.includes(s) ? [s] : names.filter((n) => /^\[\w+\]$/.test(n));
    for (const n of pick) {
      const next = join(dir, n);
      const hit = walk(next, rest, [...chain, next], n === s ? params : { ...params, [n.slice(1, -1)]: s });
      if (hit) return hit;
    }
    const opt = names.find((n) => n.startsWith('[[...'));
    return opt ? { dir: join(dir, opt), chain: [...chain, join(dir, opt)], params: { ...params, [opt.slice(5, -2)]: segs } } : null;
  };
  return walk(APP, path.split('/').filter(Boolean), [APP], {});
}

type Mod = { metadata?: Metadata; generateMetadata?: (a: { params: Promise<Params>; searchParams: Promise<object> }) => Promise<Metadata> };

/** The robots value Next renders for a path: the page's own, else the nearest layout's. */
async function robotsOf(path: string): Promise<Metadata['robots']> {
  const r = routeOf(path === '/' ? '/home' : path); // next.config rewrites / to /home
  if (!r) throw new Error(`no route serves ${path}`);
  const files = [...r.chain.map((d) => join(d, 'layout.tsx')), join(r.dir, 'page.tsx')].filter((f) => existsSync(f) && f !== join(APP, 'layout.tsx'));
  let robots: Metadata['robots'];
  for (const f of files) {
    if (!/export (const metadata|async function generateMetadata|function generateMetadata)/.test(readFileSync(f, 'utf8'))) continue;
    const mod = (await import(/* @vite-ignore */ f)) as Mod;
    const md = mod.generateMetadata ? await mod.generateMetadata({ params: Promise.resolve(r.params), searchParams: Promise.resolve({}) }) : mod.metadata;
    if (md && 'robots' in md && md.robots !== undefined) robots = md.robots;
  }
  return robots;
}

const general = (r: Metadata['robots']) => (typeof r === 'string' ? /noindex/.test(r) : r?.index === false);
const google = (r: Metadata['robots']) => general(r) || (typeof r === 'object' && r !== null && typeof r.googleBot === 'object' && r.googleBot?.index === false);

const HELD = [
  '/contractors/the-boeing-company', '/contractors/the-boeing-company/contracts', '/contractors/the-boeing-company/naics', '/contractors/the-boeing-company/agencies',
  '/contractors/compagnie-industrielle-de-delle', '/contractors/compagnie-industrielle-de-delle/contracts',
  '/contractors/ernst-and-young-llp/naics', '/contractors/ernst-and-young-llp/contracts/2',
  '/forecasts/road-repair-11111111-1111-4111-8111-111111111111', '/offices/W912PL', '/opportunity/road-repair-abc', '/psc/r425', '/naics/541512/fl', '/set-aside/8a/541512',
];

describe('the sitemap and the robots tag read one list', () => {
  it('the index lists the priority sitemap and nothing else', () => {
    expect([...SITEMAP_CHILDREN]).toEqual(['sitemap-priority.xml']);
  });

  it('lists each page once, and every listed contractor', () => {
    expect(new Set(listed).size).toBe(listed.length);
    for (const p of LISTED_CONTRACTOR_PATHS) expect(listed).toContain(p);
    expect(new Set(LISTED_CONTRACTORS.map((c) => c.slug)).size).toBe(LISTED_CONTRACTORS.length);
  });

  it('no listed page is held or noindexed, by its real metadata', { timeout: 120_000 }, async () => {
    const wrong: string[] = [];
    for (const path of listed) {
      if (isHeldFromGoogle(path)) wrong.push(`${path}: held by the list`);
      const r = routeOf(path === '/' ? '/home' : path);
      if (r && existsSync(join(r.dir, 'route.ts'))) {
        // Hand-built HTML: a success page must not carry a robots tag. Error pages (404/503) may.
        const src = readFileSync(join(r.dir, 'route.ts'), 'utf8');
        const tags = src.split('\n').filter((l) => /name="robots"|X-Robots-Tag/i.test(l) && !/Not found|Temporarily unavailable/i.test(l));
        if (tags.length) wrong.push(`${path}: ${tags[0].trim().slice(0, 80)}`);
        continue;
      }
      if (google(await robotsOf(path))) wrong.push(`${path}: noindex`);
    }
    expect(wrong).toEqual([]);
  });

  it.each(HELD)('%s is held from Google only, and absent from the sitemap', async (path) => {
    expect(listed).not.toContain(path);
    const robots = await robotsOf(path);
    expect(google(robots)).toBe(true);
    expect(general(robots)).toBe(false); // Bing and AI assistants still index it
    expect(robots).toEqual({ googleBot: { index: false, follow: true } });
  });

  it('glossary and NAICS pages stay indexable but outside the priority sitemap', async () => {
    for (const p of ['/glossary', '/naics', '/naics/541512']) {
      expect(listed).not.toContain(p);
      expect(googleRobots(p)).toBeUndefined();
    }
  });

  it('the hold never sets a general directive', () => {
    expect(Object.keys(GOOGLE_HOLD)).toEqual(['googleBot']);
  });

  it('the home page links every hub, and every listed page is linked from the site', () => {
    const home = readFileSync(join(APP, 'home/page.tsx'), 'utf8');
    for (const hub of ['/top', '/naics', '/blog', '/learn', '/glossary', '/set-asides', '/contractors', '/agencies']) expect(home).toContain(`href=\\"${hub}\\"`);
    expect(readFileSync(join(APP, 'contractors/page.tsx'), 'utf8')).toContain('LISTED_CONTRACTORS.map');
  });
});
