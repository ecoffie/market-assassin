import { describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// 2026-11-30: the sitemap recipient list (KV, 90-day TTL) expired with nothing to rebuild it, so the
// contractor, contracts and contractor-tab sitemaps answered 503 and the hourly warmer warmed nothing.
describe('the sitemap recipient list is rebuilt by the cron, and only by the cron', () => {
  it('the hourly contractor warmer rebuilds the list when it is cold', () => {
    const cron = readFileSync('src/app/api/cron/warm-contractor-pages/route.ts', 'utf8');
    const fn = cron.slice(cron.indexOf('async function sitemapSlugs'), cron.indexOf('type WarmResult'));
    expect(fn).toMatch(/if \(recipients\.length === 0\)[\s\S]*await warmTopRecipientsForSitemap\(\)/);
  });

  it('no crawler-reachable code calls the live rebuild', () => {
    const hits = execSync("git grep -l 'warmTopRecipientsForSitemap' -- src", { encoding: 'utf8' })
      .trim().split('\n').filter((f) => f && !f.endsWith('.unit.test.ts'));
    expect(hits.sort()).toEqual(['src/app/api/cron/warm-contractor-pages/route.ts', 'src/lib/bigquery/recipients.ts']);
  });
});
