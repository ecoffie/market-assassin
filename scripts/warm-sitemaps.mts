/**
 * Ask getmindy.ai for every sitemap child once, so the CDN holds a fresh copy after a deploy.
 * Run by .github/workflows/sitemap-warm.yml. Read-only: plain GETs of public URLs.
 * Usage: npx tsx scripts/warm-sitemaps.mts [origin] [--wait-for <sha>]   (default https://getmindy.ai)
 * --wait-for: first wait (up to 40 min) until getmindy.ai serves a build containing <sha>.
 */
import { childSitemapUrls, warmSitemaps } from '../src/lib/seo/sitemap-warm';
import { containsCommit, servingDeployment, sleep } from './release/lib/production';

const args = process.argv.slice(2);
const waitIdx = args.indexOf('--wait-for');
const waitFor = waitIdx >= 0 ? args.splice(waitIdx, 2)[1] : undefined;
const origin = (args[0] || 'https://getmindy.ai').replace(/\/$/, '');

if (waitFor) {
  const deadline = Date.now() + 40 * 60_000;
  for (;;) {
    // A failed read is "not known yet", logged with its reason and retried; it is never read as "not deployed".
    let state: string;
    try {
      const serving = await servingDeployment();
      if (serving.sha && (await containsCommit(serving.sha, waitFor))) {
        console.log(`getmindy.ai serves ${serving.sha.slice(0, 9)}, which contains ${waitFor.slice(0, 9)}`);
        break;
      }
      state = serving.sha === null ? `unknown: ${serving.reason}` : `serving ${serving.sha.slice(0, 9)}`;
    } catch (e) {
      state = `read failed: ${(e as Error).message}`;
    }
    console.log(`waiting for ${waitFor.slice(0, 9)} (${state})`);
    if (Date.now() > deadline) {
      console.error(`gave up: getmindy.ai did not serve ${waitFor.slice(0, 9)} within 40 min (${state})`);
      process.exit(1);
    }
    await sleep(60_000);
  }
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
