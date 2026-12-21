/**
 * Every production deploy empties Vercel's CDN cache, so the first crawler to ask for a big
 * sitemap child after a deploy waited 12-19 s while it was rebuilt from the database (Guardian,
 * 2026-12-20: offices 17.8 s, facets 17.2 s, forecasts 12.3 s, opportunities 19.0 s, all MISS;
 * the same files answer in 0.2-0.7 s once cached). sitemap-warm.yml asks for every child right
 * after Vercel marks a Production deploy ready, so a crawler gets the cached copy.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { childSitemapUrls, waitForCommit, warmSitemaps } from './sitemap-warm';

const ORIGIN = 'https://getmindy.ai';
const INDEX = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://getmindy.ai/sitemap-static.xml</loc></sitemap>
  <sitemap><loc>https://getmindy.ai/sitemap-offices.xml</loc></sitemap>
  <sitemap><loc>https://getmindy.ai/sitemap-offices.xml</loc></sitemap>
  <sitemap><loc>https://evil.example/sitemap-x.xml</loc></sitemap>
  <sitemap><loc>https://getmindy.ai/blog/not-a-sitemap</loc></sitemap>
  <sitemap><loc>https://getmindy.ai/sitemap-a&amp;b.xml</loc></sitemap>
</sitemapindex>`;

describe('childSitemapUrls', () => {
  it('keeps only this site\'s sitemap children, once each, with entities decoded', () => {
    expect(childSitemapUrls(INDEX, ORIGIN)).toEqual([
      'https://getmindy.ai/sitemap-static.xml',
      'https://getmindy.ai/sitemap-offices.xml',
      'https://getmindy.ai/sitemap-a&b.xml',
    ]);
  });

  it('returns nothing for a page that is not a sitemap index', () => {
    expect(childSitemapUrls('<html><body>challenge</body></html>', ORIGIN)).toEqual([]);
  });
});

function fakeFetch(plan: Record<string, number[]>) {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    const status = plan[url]?.shift() ?? 200;
    return { status, text: async () => '' };
  };
  return { fn, calls };
}

describe('warmSitemaps', () => {
  it('asks for every child and reports each one', async () => {
    const { fn, calls } = fakeFetch({});
    const r = await warmSitemaps(['https://getmindy.ai/a.xml', 'https://getmindy.ai/b.xml'], fn, { retryDelayMs: 0 });
    expect(calls).toEqual(['https://getmindy.ai/a.xml', 'https://getmindy.ai/b.xml']);
    expect(r.every((x) => x.ok)).toBe(true);
  });

  it('retries a failed child, then gives up and marks it not ok', async () => {
    const { fn, calls } = fakeFetch({ 'https://getmindy.ai/a.xml': [503, 200], 'https://getmindy.ai/b.xml': [503, 503, 503] });
    const r = await warmSitemaps(['https://getmindy.ai/a.xml', 'https://getmindy.ai/b.xml'], fn, { retryDelayMs: 0, attempts: 3 });
    expect(r.find((x) => x.url.endsWith('a.xml'))).toMatchObject({ ok: true, status: 200, attempts: 2 });
    expect(r.find((x) => x.url.endsWith('b.xml'))).toMatchObject({ ok: false, status: 503, attempts: 3 });
    expect(calls.filter((u) => u.endsWith('b.xml'))).toHaveLength(3);
  });

  it('treats a thrown fetch as a failed attempt, not a crash', async () => {
    let n = 0;
    const fn = async () => { n++; if (n === 1) throw new Error('fetch failed'); return { status: 200, text: async () => '' }; };
    const r = await warmSitemaps(['https://getmindy.ai/a.xml'], fn, { retryDelayMs: 0 });
    expect(r[0]).toMatchObject({ ok: true, attempts: 2 });
  });
});

describe('waitForCommit', () => {
  it('treats a failed read as not known yet and keeps waiting until production is live', async () => {
    const reads = [
      async () => { throw new Error('GitHub 502'); },
      async () => ({ live: false, state: 'serving old' }),
      async () => ({ live: true, state: 'serving new' }),
    ];
    let n = 0;
    const lines: string[] = [];
    const ok = await waitForCommit(() => reads[n++](), { deadlineMs: 60_000, intervalMs: 0, log: (l) => lines.push(l) });
    expect(ok).toBe(true);
    expect(n).toBe(3);
    expect(lines[0]).toMatch(/read failed: GitHub 502/);
  });

  it('formats a non-Error throw safely', async () => {
    const lines: string[] = [];
    const reads = [async () => { throw 'plain string'; }, async () => ({ live: true, state: '' })];
    let n = 0;
    await waitForCommit(() => reads[n++](), { intervalMs: 0, log: (l) => lines.push(l) });
    expect(lines[0]).toBe('waiting (read failed: plain string)');
  });

  it('gives up and returns false once the deadline passes, on an injected clock', async () => {
    let clock = 0;
    let reads = 0;
    const sleeps: number[] = [];
    const ok = await waitForCommit(async () => { reads++; return { live: false, state: 'serving old' }; }, {
      deadlineMs: 5 * 60_000,
      intervalMs: 60_000,
      log: () => {},
      now: () => clock,
      sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    });
    expect(ok).toBe(false);
    expect(reads).toBe(7);
    expect(sleeps).toEqual(Array(6).fill(60_000));
  });
});

describe('sitemap-warm.yml', () => {
  const yml = readFileSync(join(__dirname, '../../../.github/workflows/sitemap-warm.yml'), 'utf8');

  // Vercel's Production deployment_status never started a workflow here (0 runs for the 12-21 12:46Z deploy),
  // so the job starts on the push to main and waits until getmindy.ai serves that commit.
  it('runs on a push to main, and by hand, and waits for production to serve the push', () => {
    expect(yml).toMatch(/^\s{2}push:\s*\n\s+branches: \[main\]/m);
    expect(yml).toMatch(/^\s{2}workflow_dispatch:/m);
    expect(yml).not.toMatch(/^\s{2}deployment_status:/m);
    expect(yml).toMatch(/--wait-for "\$GITHUB_SHA"/);
  });

  it('reads nothing secret and writes nothing', () => {
    expect(yml).toMatch(/permissions:\s*\n\s+contents: read\s*\n\s+deployments: read\s*\n\S/);
    expect(yml).not.toMatch(/secrets\./);
    expect(yml).not.toMatch(/pull_request_target:/);
  });

  it('runs the warm script', () => {
    expect(yml).toMatch(/scripts\/warm-sitemaps\.mts/);
  });
});
