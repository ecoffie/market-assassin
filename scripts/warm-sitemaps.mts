/**
 * Ask getmindy.ai for every sitemap child once, so the CDN holds a fresh copy after a deploy.
 * Run by .github/workflows/sitemap-warm.yml. Read-only: plain GETs of public URLs.
 * Usage: npx tsx scripts/warm-sitemaps.mts [origin] [--wait-for <sha>]   (default https://getmindy.ai)
 * --wait-for: first wait (up to 40 min) until getmindy.ai serves a build containing <sha>.
 */
import { childSitemapUrls, waitForCommit, warmSitemaps } from '../src/lib/seo/sitemap-warm';
import { containsCommit, servingDeployment } from './release/lib/production';

const args = process.argv.slice(2);
const waitIdx = args.indexOf('--wait-for');
const waitFor = waitIdx >= 0 ? args.splice(waitIdx, 2)[1] : undefined;
const origin = (args[0] || 'https://getmindy.ai').replace(/\/$/, '');

if (waitFor) {
  const live = await waitForCommit(async () => {
    const serving = await servingDeployment();
    if (serving.sha === null) return { live: false, state: `unknown: ${serving.reason}` };
    return { live: await containsCommit(serving.sha, waitFor), state: `serving ${serving.sha.slice(0, 9)}` };
  });
  if (!live) {
    console.error(`gave up: getmindy.ai did not serve ${waitFor.slice(0, 9)} within 40 min`);
    process.exit(1);
  }
  console.log(`getmindy.ai serves a build containing ${waitFor.slice(0, 9)}`);
}
const headers = { 'User-Agent': 'mindy-sitemap-warm (+https://github.com/ecoffie/market-assassin)' };
const get = (url: string) => fetch(url, { headers, signal: AbortSignal.timeout(60_000) });

const index = await get(`${origin}/sitemap-index.xml`);
const children = childSitemapUrls(await index.text(), origin);
if (index.status !== 200 || children.length === 0) {
  console.error(`sitemap index unreadable (HTTP ${index.status}, ${children.length} children)`);
  process.exit(1);
}

const results = await warmSitemaps(children, get);
for (const r of results) {
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.status ?? 'error'} ${(r.ms / 1000).toFixed(1)}s x${r.attempts} ${r.url}`);
}
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} sitemap children warm`);
process.exit(failed.length ? 1 : 0);
