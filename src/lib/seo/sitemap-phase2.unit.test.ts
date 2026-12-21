/**
 * SEO recovery Phase 2 (2026-11-12): sitemap split, data-dated lastmod, the opportunity
 * pagination fix, and crawlable internal links.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const m = vi.hoisted(() => ({
  mget: vi.fn(),
  recipients: vi.fn(),
  served: vi.fn(),
  rowCounts: vi.fn(),
  oppPages: [] as Array<{ data: unknown[] | null; error: { message: string } | null }>,
  oppCalls: [] as Array<{ filters: string[]; range: [number, number] }>,
  // The sow half (short description, long sow_text) is answered here, by filters, not from the
  // shared queue: it pages by notice_id bucket, so its call count is not fixed.
  sowCalls: [] as string[][],
  sowPage: null as null | ((filters: string[]) => { data: unknown[] | null; error: { message: string } | null }),
  // Optional description-half dataset: when set, non-sow .limit() reads answer from it by keyset
  // (gt:notice_id, ascending), like Postgres would; failAtCall makes one statement time out.
  descRows: null as null | Array<{ notice_id: string }>,
  descFailAtCall: -1,
}));

vi.mock('@vercel/kv', () => ({ kv: { mget: m.mget } }));
vi.mock('@/lib/bigquery/recipients', async (orig) => ({
  ...(await orig<typeof import('@/lib/bigquery/recipients')>()),
  getTopRecipientsForSitemap: m.recipients,
}));
vi.mock('@/lib/awards-serving', async (orig) => ({
  ...(await orig<typeof import('@/lib/awards-serving')>()),
  getServedContractsAsOf: m.served,
}));
vi.mock('@/lib/seo/subpage-row-counts', () => ({ getSubpageRowCounts: m.rowCounts }));
// A PostgREST-shaped fake: records filters + range per request, returns queued pages.
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const filters: string[] = [];
      const q: Record<string, unknown> = {};
      for (const f of ['select', 'eq', 'neq', 'lt', 'gt', 'gte', 'like', 'or', 'not', 'order']) {
        q[f] = (...a: unknown[]) => { filters.push(`${f}:${a.map(String).join('|')}`); return q; };
      }
      q.range = (from: number, to: number) => {
        m.oppCalls.push({ filters: [...filters], range: [from, to] });
        return Promise.resolve(m.oppPages.shift() ?? { data: [], error: null });
      };
      q.limit = (n: number) => {
        if (filters.some((f) => f.startsWith('not:description'))) {
          m.sowCalls.push([...filters, `limit:${n}`]);
          return Promise.resolve(m.sowPage ? m.sowPage([...filters, `limit:${n}`]) : { data: [], error: null });
        }
        m.oppCalls.push({ filters: [...filters, `limit:${n}`], range: [0, n - 1] });
        if (m.descRows) {
          if (m.oppCalls.length - 1 === m.descFailAtCall) {
            return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } });
          }
          const gt = filters.find((f) => f.startsWith('gt:notice_id|'))?.slice('gt:notice_id|'.length);
          const sorted = [...m.descRows].sort((a, b) => (a.notice_id < b.notice_id ? -1 : 1));
          return Promise.resolve({ data: sorted.filter((r) => gt === undefined || r.notice_id > gt).slice(0, n), error: null });
        }
        return Promise.resolve(m.oppPages.shift() ?? { data: [], error: null });
      };
      return q;
    },
  }),
}));

import { toLastmod, latestLastmod, renderUrlset, renderSitemapIndex } from './sitemap-xml';
import {
  opportunityStatus, opportunityStatusLabel, getOpportunitySitemapEntries, getClosedOpportunitySitemapEntries,
  getRelatedOpenOpportunities, isIndexableOpp,
} from './opportunities';
import { contractorSections, staticEntries, SITEMAP_CHILDREN, HELD_SITEMAP_CHILDREN } from './sitemap-sections';
import { servableAwardIds, isLinkableAwardId, awardHref } from './award-links';
import { resolveHubTargets } from './hub-links';
import { FEATURE_PAGES } from '@/lib/public-site/features';

const NOW = new Date('2026-11-12T12:00:00Z');
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  m.mget.mockReset();
  m.recipients.mockReset();
  m.served.mockReset();
  m.rowCounts.mockReset().mockResolvedValue(new Map());
  m.oppPages = [];
  m.oppCalls = [];
  m.sowCalls = [];
  m.sowPage = null;
  m.descRows = null;
  m.descFailAtCall = -1;
});

describe('lastmod is a data date or nothing', () => {
  it('normalizes real dates and rejects invalid or future ones', () => {
    expect(toLastmod('2026-08-20', NOW)).toBe('2026-08-20');
    expect(toLastmod('2026-11-10T22:15:00Z', NOW)).toBe('2026-11-10');
    expect(toLastmod('not a date', NOW)).toBeNull();
    expect(toLastmod(null, NOW)).toBeNull();
    expect(toLastmod('2027-01-01', NOW)).toBeNull(); // a future date is not a modification time
  });
  it('takes the latest valid date', () => {
    expect(latestLastmod(['2026-10-01', null, '2026-10-18T05:00:00Z', 'junk'], NOW)).toBe('2026-10-18');
    expect(latestLastmod([null, undefined], NOW)).toBeNull();
  });
  it('omits <lastmod> when unknown and escapes XML', () => {
    const xml = renderUrlset([
      { url: 'https://getmindy.ai/a?x=1&y=2', changeFrequency: 'weekly', priority: 0.5 },
      { url: 'https://getmindy.ai/b', lastModified: '2026-10-01' },
    ]);
    expect(xml).toContain('<loc>https://getmindy.ai/a?x=1&amp;y=2</loc>');
    expect(xml.split('<url>')[1]).not.toContain('<lastmod>');
    expect(xml).toContain('<lastmod>2026-10-01</lastmod>');
  });
  it('no section stamps the build time as lastmod', () => {
    const src = read('src/lib/seo/sitemap-sections.ts').replace(/^\s*(\/\/|\*).*$/gm, '');
    expect(src).not.toMatch(/lastModified:\s*(now|new Date\(\))/);
    expect(staticEntries().filter((e) => e.lastModified && !e.url.includes('/blog/'))).toEqual([]);
  });
});

describe('the sitemap is split by page family', () => {
  it('the index lists one child per family and no build-time lastmod', () => {
    // The original six stay first and in order; later families are appended after them.
    expect(SITEMAP_CHILDREN.slice(0, 6)).toEqual([
      'sitemap-static.xml', 'sitemap-contractors.xml', 'sitemap-contracts.xml',
      'sitemap-contractor-tabs.xml', 'sitemap-opportunities.xml', 'sitemap-facets.xml',
    ]);
    // Families added 2026-11-17: listed now, or held back for a phased release.
    expect(SITEMAP_CHILDREN).toEqual(expect.arrayContaining(['sitemap-forecasts.xml', 'sitemap-offices.xml']));
    expect(HELD_SITEMAP_CHILDREN).toEqual(expect.arrayContaining([
      'sitemap-opportunities-closed.xml',
      'sitemap-recompetes-1.xml', 'sitemap-recompetes-2.xml', 'sitemap-recompetes-3.xml',
    ]));
    const all = [...SITEMAP_CHILDREN, ...HELD_SITEMAP_CHILDREN];
    expect(new Set(all).size).toBe(all.length);
    for (const c of all) expect(() => read(`src/app/${c}/route.ts`)).not.toThrow();
    const xml = renderSitemapIndex(SITEMAP_CHILDREN.map((c) => ({ loc: `https://getmindy.ai/${c}` })));
    expect(xml.match(/<sitemap>/g)).toHaveLength(SITEMAP_CHILDREN.length);
    expect(xml).not.toContain('<lastmod>');
  });
});

describe('static sitemap lists the MCP, map and feature pages', () => {
  // Each of these served 200 with a self canonical but was missing from sitemap-static.xml.
  const MCP_AND_MAP = ['/mcp', '/mcp/setup', '/mcp/gallery', '/mcp/pricing', '/opportunity-map'];
  it('lists /mcp, its public subpages and /opportunity-map', () => {
    const urls = new Set(staticEntries().map((e) => e.url));
    for (const path of MCP_AND_MAP) expect(urls).toContain(`https://getmindy.ai${path}`);
  });
  it('lists every /features/<slug> page from FEATURE_PAGES, once', () => {
    expect(FEATURE_PAGES.length).toBeGreaterThan(0);
    const urls = staticEntries().map((e) => e.url);
    for (const f of FEATURE_PAGES) {
      expect(urls.filter((u) => u === `https://getmindy.ai/features/${f.slug}`)).toHaveLength(1);
    }
    expect(new Set(urls).size).toBe(urls.length);
  });
  it('every listed page is self-canonical and not noindexed in its source', () => {
    const pages: Array<[string, RegExp]> = [
      ['src/app/mcp/page.tsx', /canonical:\s*'\/mcp'/],
      ['src/app/mcp/setup/page.tsx', /canonical:\s*'https:\/\/getmindy\.ai\/mcp\/setup'/],
      ['src/app/mcp/gallery/page.tsx', /canonical:\s*'\/mcp\/gallery'/],
      ['src/app/mcp/pricing/page.tsx', /canonical:\s*'https:\/\/getmindy\.ai\/mcp\/pricing'/],
      ['src/app/features/[slug]/page.tsx', /canonical:\s*url\b/],
      ['src/lib/opportunities/share-metadata.ts', /rel="canonical" href="\$\{url\}"/],
    ];
    for (const [file, canonical] of pages) {
      const src = read(file);
      expect(src, file).toMatch(canonical);
      expect(src, file).not.toMatch(/noindex|index:\s*false/);
    }
  });
});

describe('contractor sections keep the existing gates and add data lastmod', () => {
  const rec = (name: string, uei: string, ob: number, n: number) =>
    ({ recipient_name: name, rollup_uei: uei, total_obligated: ob, award_count: n, distinct_agency_count: 3, distinct_naics_count: 3 });

  it('lists only non-thin, serveable contractors, dated by their latest award action', async () => {
    m.recipients.mockResolvedValue([
      rec('Big Co', 'U1', 5e8, 100),     // serveable, served contracts page
      rec('Cold Co', 'U2', 5e8, 100),    // not in KV → not listed anywhere
      rec('Thin Co', 'U3', 10_000, 1),   // thin gate
    ]);
    m.mget.mockImplementation(async (...keys: string[]) =>
      keys.map((k) => (k.includes(':big-co:') ? [{ last_action_date: '2026-08-20' }] : k.includes(':thin-co:') ? [{ last_action_date: '2026-01-01' }] : null)),
    );
    m.served.mockResolvedValue({ ok: true, asOf: new Map([['U1', '2026-08-11'], ['U2', '2026-08-11']]) });
    const s = await contractorSections({ contracts: true });
    expect(s.profiles).toEqual([
      expect.objectContaining({ url: 'https://getmindy.ai/contractors/big-co', lastModified: '2026-08-20' }),
    ]);
    expect(s.contracts).toEqual([
      expect.objectContaining({ url: 'https://getmindy.ai/contractors/big-co/contracts', lastModified: '2026-08-11' }),
    ]);
  });

  it('refuses (→ 503) instead of publishing an empty family', async () => {
    m.recipients.mockResolvedValue([]);
    await expect(contractorSections()).rejects.toThrow(/unavailable/);

    m.recipients.mockResolvedValue([rec('Big Co', 'U1', 5e8, 100)]);
    m.mget.mockRejectedValue(new Error('KV down'));
    await expect(contractorSections()).rejects.toThrow(/profile cache unreadable/);

    m.mget.mockResolvedValue([[{ last_action_date: '2026-08-20' }]]);
    m.served.mockResolvedValue({ ok: false, reason: 'postgrest: timeout' });
    await expect(contractorSections({ contracts: true })).rejects.toThrow(/served contracts table unreadable/);
  });
});

describe('opportunities: open / closed / awarded', () => {
  it('active does not mean open', () => {
    expect(opportunityStatus({ notice_type: 'Award Notice', response_deadline: null }, NOW)).toBe('awarded');
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: '2026-11-01T00:00:00Z' }, NOW)).toBe('closed');
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: '2026-12-01T00:00:00Z' }, NOW)).toBe('open');
    expect(opportunityStatus({ notice_type: 'Sources Sought', response_deadline: null }, NOW)).toBe('open');
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: null }, NOW)).toBe('open');
    expect(opportunityStatus({ notice_type: 'Justification', response_deadline: null, active: true }, NOW)).toBe('closed');
    expect(opportunityStatus({ notice_type: 'Presolicitation', response_deadline: null, active: true }, NOW)).toBe('closed');
    expect(opportunityStatus({ notice_type: 'Special Notice', response_deadline: null, active: true }, NOW)).toBe('closed');
  });
});

describe('opportunity sitemap pagination (the 798 cap)', () => {
  const row = (i: number, extra: Record<string, unknown> = {}) => ({
    notice_id: `N${String(i).padStart(6, '0')}abcd`, title: `Engineering support services ${i}`,
    notice_type: 'Solicitation', response_deadline: '2026-12-15T00:00:00Z',
    posted_date: '2026-10-01T00:00:00Z', seo_enriched_at: '2026-10-05T00:00:00Z', ...extra,
  });
  const page = (from: number, n: number) => ({ data: Array.from({ length: n }, (_, k) => row(from + k)), error: null });

  it('reads past PostgREST’s 1,000-row clip and never selects the 20 KB text columns', async () => {
    // description-qualified: 2,500 rows across several keyset pages; sow-qualified: 0 (m.sowPage default)
    m.descRows = Array.from({ length: 2500 }, (_, i) => row(i));
    const rows = await getOpportunitySitemapEntries(NOW);
    expect(rows).toHaveLength(2500);
    expect(m.oppCalls.length).toBeGreaterThan(2);
    for (const c of m.oppCalls) {
      const select = c.filters.find((f) => f.startsWith('select:'))!;
      expect(select).not.toMatch(/description|sow_text/);
    }
    expect(rows[0]).toEqual(expect.objectContaining({ status: 'open', lastModified: '2026-10-05' }));
  });

  it('runs the thin test in Postgres and excludes closed notices', async () => {
    m.oppPages = [
      { data: [row(1), row(2, { response_deadline: '2026-11-12T01:00:00Z' }), row(3, { notice_type: 'Award Notice', response_deadline: null })], error: null },
    ];
    const rows = await getOpportunitySitemapEntries(NOW);
    expect(rows.map((r) => r.status)).toEqual(['open', 'awarded']); // row 2 closed earlier today
    const desc = m.oppCalls[0].filters.find((f) => f.startsWith('like:description'))!;
    expect(desc).toBe(`like:description|${'_'.repeat(200)}*`);
  });

  it('a short-description row qualifies only if sow_text alone clears the bar (a subset of the page rule)', () => {
    // The page's rule would accept 150 + 60; the sitemap's server-side test would not. Subset = safe.
    expect(isIndexableOpp({ title: 'Engineering services', description: 'x'.repeat(150), sow_text: 'y'.repeat(60) })).toBe(true);
    const src = read('src/lib/seo/opportunities.ts');
    expect(src).toContain(".not('description', 'like', atLeast(MIN_BODY)).like('sow_text', atLeast(MIN_BODY))");
  });

  it('throws when the description half fails instead of returning a partial list', async () => {
    m.oppPages = [page(0, 1000), { data: null, error: { message: 'canceling statement due to statement timeout' } }];
    await expect(getOpportunitySitemapEntries(NOW)).rejects.toThrow(/\(description\).*statement timeout/);
  });

  // Production 2026-12-13T20:08Z (after #3388): "opportunity sitemap (description) page 8:
  // canceling statement due to statement timeout". OFFSET 8000 re-walks every earlier match.
  it('the description half pages by notice_id keyset, never by offset, and lists the same URLs', async () => {
    // Ids deliberately not in insertion order: the keyset must follow notice_id order.
    const ids = Array.from({ length: 2345 }, (_, i) => `${((i * 7919) % 2345).toString(16).padStart(6, '0')}cafe`);
    m.descRows = ids.map((id, i) => row(i, { notice_id: id, title: `Engineering support services ${id}` }));
    const rows = await getOpportunitySitemapEntries(NOW);
    const expected = [...ids].sort().map((id) => `engineering-support-services-${id}-${id.slice(-8)}`);
    expect(rows.map((r) => r.slug)).toEqual(expected);
    expect(m.oppCalls.length).toBeGreaterThan(2);
    // No statement skips rows by offset: each is a LIMIT from the start of its keyset.
    for (const c of m.oppCalls) {
      expect(c.range[0]).toBe(0);
      expect(c.filters).toContain('order:notice_id|[object Object]');
      expect(c.filters).toContain(`like:description|${'_'.repeat(200)}*`);
    }
    expect(m.oppCalls[0].filters.some((f) => f.startsWith('gt:notice_id'))).toBe(false);
    for (let k = 1; k < m.oppCalls.length; k++) {
      const n = Number(m.oppCalls[k - 1].filters.find((f) => f.startsWith('limit:'))!.slice(6));
      expect(m.oppCalls[k].filters).toContain(`gt:notice_id|${[...ids].sort()[k * n - 1]}`);
    }
  });

  // Production 2026-12-21T01:15-01:24Z (keyset, after #3460): "(description) page 1/2/5/6/7: canceling
  // statement due to statement timeout". A 1,000-row keyset page still scans too far per statement.
  it('the description half reads small keyset pages, like the sow half, so no statement scans far', async () => {
    m.descRows = Array.from({ length: 1200 }, (_, i) => row(i));
    const rows = await getOpportunitySitemapEntries(NOW);
    expect(rows).toHaveLength(1200);
    for (const c of m.oppCalls) {
      const n = Number(c.filters.find((f) => f.startsWith('limit:'))!.slice(6));
      expect(n).toBeLessThanOrEqual(250);
    }
  });

  it('a description page that still times out fails the family (503), never a partial list', async () => {
    m.descRows = Array.from({ length: 3000 }, (_, i) => row(i));
    m.descFailAtCall = 2;
    await expect(getOpportunitySitemapEntries(NOW)).rejects.toThrow(/\(description\) page 2: canceling statement due to statement timeout/);
  });

  // Production 2026-11-18 → 2026-12-13: "opportunity sitemap (sow) page 0: canceling statement
  // due to statement timeout" turned the whole sitemap into a 503 (6 times in 24 h).
  it('a sow-half timeout still lists the description half and logs the gap (200, not 503)', async () => {
    m.oppPages = [page(0, 3)];
    m.sowPage = () => ({ data: null, error: { message: 'canceling statement due to statement timeout' } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rows = await getOpportunitySitemapEntries(NOW);
    expect(rows.map((r) => r.slug)).toEqual(['engineering-support-services-0-0000abcd', 'engineering-support-services-1-0001abcd', 'engineering-support-services-2-0002abcd']);
    expect(err).toHaveBeenCalledWith(expect.stringMatching(/opportunity sitemap.*sow.*statement timeout/));
    err.mockRestore();
  });

  it('the sow half reads in bounded notice_id buckets with keyset pages, covering the whole id space', async () => {
    // Bucket "3" holds one full keyset page plus one more row; every other bucket is empty.
    const id = (k: number) => `3${String(k).padStart(31, '0')}`;
    const sowRow = (k: number) => row(0, { notice_id: id(k), title: `Sow qualified notice ${k}` });
    let lastOfFirstPage = '';
    m.sowPage = (f) => {
      const n = Number(f.find((x) => x.startsWith('limit:'))!.slice(6));
      if (f.includes('gte:notice_id|3')) {
        lastOfFirstPage = id(n - 1);
        return { data: Array.from({ length: n }, (_, k) => sowRow(k)), error: null };
      }
      if (lastOfFirstPage && f.includes(`gt:notice_id|${lastOfFirstPage}`)) return { data: [sowRow(n)], error: null };
      return { data: [], error: null };
    };
    m.oppPages = [{ data: [], error: null }];
    const rows = await getOpportunitySitemapEntries(NOW);
    const limit = Number(m.sowCalls[0].find((x) => x.startsWith('limit:'))!.slice(6));
    expect(limit).toBeLessThan(1000);
    expect(rows).toHaveLength(limit + 1);
    // Every sow statement carries an index-usable notice_id bound and the thin filter.
    for (const f of m.sowCalls) {
      expect(f.some((x) => /^(gte|gt|lt):notice_id\|/.test(x))).toBe(true);
      expect(f).toContain(`like:sow_text|${'_'.repeat(200)}*`);
      expect(f).toContain('order:notice_id|[object Object]');
    }
    // First bucket has no lower bound, last has no upper bound: no notice_id falls between buckets.
    const firsts = m.sowCalls.filter((f) => !f.some((x) => x.startsWith('gt:notice_id')));
    expect(firsts).toHaveLength(16);
    expect(firsts[0].some((x) => x.startsWith('gte:notice_id'))).toBe(false);
    expect(firsts[0]).toContain('lt:notice_id|1');
    expect(firsts[15]).toContain('gte:notice_id|f');
    expect(firsts[15].some((x) => x.startsWith('lt:notice_id'))).toBe(false);
    // The keyset page resumes after the last id read, still inside its bucket.
    expect(m.sowCalls).toContainEqual(expect.arrayContaining([`gt:notice_id|${lastOfFirstPage}`, 'lt:notice_id|4']));
  });
});

describe('award links point at crawlable pages that can serve', () => {
  it('links only ids whose award record is cached; a cached [] (not found) is not linked', async () => {
    m.mget.mockResolvedValue([[{ award_id: 'A_1' }], [], null]);
    const s = await servableAwardIds(['A_1', 'A_2', 'A_3', 'bad id!', null, 'A_1']);
    expect([...s]).toEqual(['A_1']);
    expect(m.mget).toHaveBeenCalledWith(
      expect.stringContaining(':awards:detail:A_1'), expect.stringContaining(':awards:detail:A_2'), expect.stringContaining(':awards:detail:A_3'),
    );
  });
  it('fails closed on a KV error', async () => {
    m.mget.mockRejectedValue(new Error('KV down'));
    expect((await servableAwardIds(['A_1'])).size).toBe(0);
  });
  it('validates ids like the award route does, and never builds a /contracts/<piid> link', () => {
    expect(isLinkableAwardId('CONT_AWD_N6426725C0352_9700_-NONE-_-NONE-')).toBe(true);
    expect(isLinkableAwardId('../etc')).toBe(false);
    expect(awardHref('CONT_AWD_X')).toBe('/awards/CONT_AWD_X');
    for (const f of [
      'src/app/contractors/[slug]/contracts/[[...page]]/page.tsx',
      'src/app/awards/page.tsx',
      'src/app/contractors/[slug]/page.tsx',
    ]) {
      expect(read(f), f).not.toMatch(/href=\{?`\/contracts\/\$\{/);
    }
  });
});

describe('contractor hub links', () => {
  it('links serveable slugs as-is, follows aliases to a serveable canonical, drops the rest', async () => {
    m.mget.mockImplementation(async (...keys: string[]) =>
      keys.map((k) => {
        if (k.includes('rollup:by-slug:live-co:')) return [{ last_action_date: '2026-08-01' }];
        if (k.includes('rollup:by-slug:parent-co:')) return [{ last_action_date: '2026-08-01' }];
        if (k.includes('canonical-of:old-name:')) return [{ canonical_slug: 'parent-co' }];
        if (k.includes('canonical-of:alias-to-cold:')) return [{ canonical_slug: 'cold-parent' }];
        return null;
      }),
    );
    const t = await resolveHubTargets(['live-co', 'old-name', 'alias-to-cold', 'dead-co']);
    expect(t).toEqual(new Map([['live-co', 'live-co'], ['old-name', 'parent-co']]));
  });
  it('returns null (fall back to the unverified list) when KV cannot be read', async () => {
    m.mget.mockRejectedValue(new Error('KV down'));
    expect(await resolveHubTargets(['live-co'])).toBeNull();
  });
});

describe('closed opportunities: honest label, own sitemap child', () => {
  const row = (i: number, extra: Record<string, unknown> = {}) => ({
    notice_id: `C${String(i).padStart(6, '0')}abcd`, title: `Janitorial services for building ${i}`,
    notice_type: 'Solicitation', active: true, response_deadline: '2026-06-15T00:00:00Z',
    posted_date: '2026-05-01T00:00:00Z', seo_enriched_at: null, ...extra,
  });

  it('an archived notice is never "open", whatever its deadline field says', () => {
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: '2027-01-01T00:00:00Z', active: false }, NOW)).toBe('closed');
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: null, active: false }, NOW)).toBe('closed');
    expect(opportunityStatus({ notice_type: 'Award Notice', response_deadline: null, active: false }, NOW)).toBe('awarded');
    // #1557: a solicitation with no deadline stays open. Non-respondable types do not.
    expect(opportunityStatus({ notice_type: 'Solicitation', response_deadline: null }, NOW)).toBe('open');
  });

  it('labels state only what the row establishes', () => {
    expect(opportunityStatusLabel({ notice_type: 'Solicitation', response_deadline: '2026-06-15T00:00:00Z' }, NOW))
      .toEqual({ status: 'closed', label: 'Closed — responses were due June 15, 2026' });
    expect(opportunityStatusLabel({ notice_type: 'Solicitation', response_deadline: null, active: false }, NOW))
      .toEqual({ status: 'closed', label: 'Closed — this notice has been archived on SAM.gov' });
    // A future deadline on an archived notice is not "were due": it never passed.
    expect(opportunityStatusLabel({ notice_type: 'Solicitation', response_deadline: '2027-01-01T00:00:00Z', active: false }, NOW).label)
      .toBe('Closed — this notice has been archived on SAM.gov');
    expect(opportunityStatusLabel({ notice_type: 'Award Notice', awardee_name: 'Acme Corp', award_date: '2026-09-30' }, NOW).label)
      .toBe('Awarded to Acme Corp on September 30, 2026');
    // No named winner → no "awarded to" claim.
    expect(opportunityStatusLabel({ notice_type: 'Award Notice', awardee_name: '  ' }, NOW).label).toBe('Award notice');
    expect(opportunityStatusLabel({ notice_type: 'Solicitation', response_deadline: '2026-12-01T00:00:00Z', active: true }, NOW).label)
      .toBe('Open for responses');
    expect(opportunityStatusLabel({ notice_type: 'Justification', response_deadline: null, active: true }, NOW).label)
      .toBe('Not open for responses — no deadline is recorded on this notice type');
  });

  it('lists past-deadline, non-award notices (active or archived) within the window, newest first', async () => {
    m.oppPages = [
      {
        data: [
          row(1, { response_deadline: '2026-03-01T00:00:00Z' }),
          row(2, { response_deadline: '2026-10-01T00:00:00Z', active: false }), // archived: still listed
          row(3, { response_deadline: '2027-01-01T00:00:00Z' }),                // future: not closed
          row(4, { response_deadline: '2024-01-01T00:00:00Z' }),                // outside 24 months
          row(5, { response_deadline: null, active: false }),                   // no date to state
          row(6, { notice_type: 'Award Notice' }),                              // awards belong elsewhere
        ],
        error: null,
      },
      { data: [], error: null },
    ];
    const { rows, dropped } = await getClosedOpportunitySitemapEntries(NOW);
    expect(dropped).toBe(0);
    expect(rows.map((r) => r.slug)).toEqual([
      'janitorial-services-for-building-2-0002abcd',
      'janitorial-services-for-building-1-0001abcd',
    ]);
    expect(rows.every((r) => r.status === 'closed')).toBe(true);
    expect(rows[0].lastModified).toBe('2026-05-01');

    // The window, the exclusions and the thin gate are all in the query, before the paging.
    const f = m.oppCalls[0].filters;
    expect(f).toContain(`lt:response_deadline|${NOW.toISOString()}`);
    expect(f).toContain('gte:response_deadline|2024-11-12T12:00:00.000Z');
    expect(f).toContain('or:notice_type.is.null,notice_type.not.ilike.*award*');
    expect(f).toContain(`like:description|${'_'.repeat(200)}*`);
    expect(f.some((x) => x.startsWith('eq:active'))).toBe(false); // archived rows render too
  });

  it('caps explicitly at the per-file limit, keeping the newest deadlines', async () => {
    m.oppPages = [
      {
        data: [
          row(1, { response_deadline: '2026-01-01T00:00:00Z' }),
          row(2, { response_deadline: '2026-09-01T00:00:00Z' }),
          row(3, { response_deadline: '2026-05-01T00:00:00Z' }),
        ],
        error: null,
      },
      { data: [], error: null },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { rows, dropped } = await getClosedOpportunitySitemapEntries(NOW, 2);
    expect(dropped).toBe(1);
    expect(rows.map((r) => r.responseDeadline.slice(0, 10))).toEqual(['2026-09-01', '2026-05-01']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 older left out'));
    warn.mockRestore();
  });

  it('a read failure fails the family (503), never an empty sitemap', async () => {
    m.oppPages = [{ data: null, error: { message: 'statement timeout' } }];
    await expect(getClosedOpportunitySitemapEntries(NOW)).rejects.toThrow(/closed opportunity sitemap.*statement timeout/);
  });

  it('related links are OPEN-only and scoped in the query before the limit (NAICS, then agency)', async () => {
    const open = (i: number, extra: Record<string, unknown> = {}) => ({
      notice_id: `O${i}xyzxyz`, title: `Custodial services ${i}`, department: 'VA', notice_type: 'Solicitation',
      response_deadline: '2026-12-20T00:00:00Z', naics_code: '561720', description: 'd'.repeat(250), ...extra,
    });
    m.oppPages = [
      { data: [], error: null }, // NAICS scope: nothing open
      { data: [open(1), open(2, { response_deadline: '2026-11-12T01:00:00Z' })], error: null }, // agency scope
    ];
    const r = await getRelatedOpenOpportunities({ noticeId: 'SELF', naicsCode: '561720', department: 'VA' }, 6, NOW);
    expect(r?.scope).toBe('agency');
    expect(r?.items.map((x) => x.title)).toEqual(['Custodial services 1']); // #2 closed earlier today
    const [naicsCall, agencyCall] = m.oppCalls;
    expect(naicsCall.filters).toEqual(expect.arrayContaining([
      'eq:active|true', 'eq:naics_code|561720', 'neq:notice_id|SELF',
      'or:response_deadline.gte.2026-11-12,response_deadline.is.null',
      'or:notice_type.is.null,notice_type.not.ilike.*award*',
    ]));
    expect(agencyCall.filters).toContain('eq:department|VA');
    // The scope is applied BEFORE the limit: the limit is the last thing on the request.
    expect(agencyCall.filters[agencyCall.filters.length - 1]).toBe('limit:24');
  });

  it('a related-links read error renders no block (null), not a "none found" list', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    m.oppPages = [{ data: null, error: { message: 'boom' } }];
    expect(await getRelatedOpenOpportunities({ noticeId: 'SELF', naicsCode: '561720', department: 'VA' }, 6, NOW)).toBeNull();
    err.mockRestore();
  });

  it('closed and awarded pages offer alerts, not "track this", and the child route is wired', () => {
    const page = read('src/app/opportunity/[slug]/page.tsx');
    expect(page).toContain("Get alerts when {agency ? agency : 'this agency'} posts the next one");
    expect(page).toContain('getRelatedOpenOpportunities(opp)');
    expect(page).not.toContain('getSimilarOpportunities');
    expect(page).toContain('active: opp.active');
    expect(read('src/app/sitemap-opportunities-closed.xml/route.ts')).toContain('closedOpportunityEntries');
  });
});
