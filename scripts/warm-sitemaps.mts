/**
 * Ask getmindy.ai for every sitemap child once, so the CDN holds a fresh copy after a deploy.
 * Run by .github/workflows/sitemap-warm.yml. Read-only: plain GETs of public URLs.
 * Usage: npx tsx scripts/warm-sitemaps.mts [origin]   (default https://getmindy.ai)
 */
import { childSitemapUrls, warmSitemaps } from '../src/lib/seo/sitemap-warm';

const origin = (process.argv[2] || 'https://getmindy.ai').replace(/\/$/, '');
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
