/**
 * Mindy Institute research: download the public war.gov "Contracts for <date>" archive (DoD's daily list of awards
 * of $7.5M and up) so it can be compared with USAspending. war.gov blocks cloud IPs, so run this on a normal machine.
 *
 *   npx tsx scripts/dod-announcements/fetch-war-gov.mts [--since 2014-10-01] [--delay-ms 1500] [--max-list-pages 400]
 *
 * Walks https://www.war.gov/News/Contracts/?Page=N (newest first) until it passes --since, fetches each announcement
 * and keeps only its text, one entry per <p>/heading, in docs/research/dod-announcements/raw/FY<yyyy>.jsonl.gz
 * ({date, url, article_id, title, paragraphs[]}). Resumable: dates already saved are skipped. No parsing here;
 * contract numbers are extracted later by parse.mts so a parser fix never needs a re-download.
 * Public data only. No login, no cookies.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', 'research', 'dod-announcements', 'raw');
mkdirSync(OUT, { recursive: true });
const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const SINCE = arg('since', '2014-10-01');
const DELAY = Number(arg('delay-ms', '1500'));
const MAX_LIST = Number(arg('max-list-pages', '400'));
const BASE = 'https://www.war.gov';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

type Page = { date: string; url: string; article_id: string; title: string; paragraphs: string[] };
const fy = (date: string) => { const [y, m] = date.split('-').map(Number); return m >= 10 ? y + 1 : y; };
const fileFor = (y: number) => join(OUT, `FY${y}.jsonl.gz`);
const store = new Map<number, Map<string, Page>>();
function load(y: number): Map<string, Page> {
  if (!store.has(y)) {
    const m = new Map<string, Page>();
    if (existsSync(fileFor(y))) for (const l of gunzipSync(readFileSync(fileFor(y))).toString('utf8').split('\n')) if (l) { const p = JSON.parse(l) as Page; m.set(p.url, p); }
    store.set(y, m);
  }
  return store.get(y)!;
}
function save(y: number): void {
  const rows = [...load(y).values()].sort((a, b) => a.date.localeCompare(b.date) || a.url.localeCompare(b.url));
  writeFileSync(fileFor(y), gzipSync(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
}

async function get(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } }).catch((e) => ({ ok: false, status: String(e) }) as any);
    if (r.ok) return r.text();
    if (attempt >= 4) throw new Error(`${url}: HTTP ${r.status}`);
    await sleep(DELAY * 4 * attempt);
  }
}
const decode = (s: string) => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&lsquo;|&#8216;/g, "'").replace(/&ldquo;|&rdquo;|&#8220;|&#8221;/g, '"')
  .replace(/&ndash;|&#8211;/g, '-').replace(/&mdash;|&#8212;/g, '-').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/\s+/g, ' ').trim();
function dateFrom(text: string): string | null {
  const m = text.toLowerCase().match(/contracts for (\w+)\.? (\d{1,2}),? (\d{4})/);
  if (!m) return null;
  const mi = MONTHS.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
  return mi < 0 ? null : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}
function article(html: string): { title: string; paragraphs: string[] } {
  const title = decode(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  // The CMS puts the article in an articleBody/body container; fall back to the whole page if neither is found.
  const start = html.search(/itemprop="articleBody"|class="[^"]*\bbody\b[^"]*"/i);
  let body = start >= 0 ? html.slice(start) : html;
  const end = body.search(/<footer|class="[^"]*(share|related|footer)[^"]*"/i);
  if (end > 0) body = body.slice(0, end);
  const paragraphs = [...body.matchAll(/<(p|h[2-4]|li)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => decode(m[2])).filter((t) => t.length > 0);
  return { title, paragraphs };
}

let fetched = 0, skipped = 0, failed = 0, done = false;
const seen = new Set<string>();
for (let n = 1; n <= MAX_LIST && !done; n++) {
  const list = await get(`${BASE}/News/Contracts/${n > 1 ? `?Page=${n}` : ''}`);
  const links = [...new Set([...list.matchAll(/(?:href|article-url)="((?:https:\/\/www\.war\.gov)?\/News\/Contracts\/Contract\/Article\/(\d+)\/[^"]+)"/gi)].map((m) => (m[1].startsWith('http') ? m[1] : BASE + m[1])))];
  if (!links.length) { console.log(`list page ${n}: no links, stopping`); break; }
  for (const url of links) {
    if (seen.has(url)) continue; seen.add(url);
    const slugDate = dateFrom(url.replace(/[-/]/g, ' '));
    if (slugDate && slugDate < SINCE) { done = true; continue; }
    if (slugDate && load(fy(slugDate)).has(url)) { skipped++; continue; }
    await sleep(DELAY);
    try {
      const a = article(await get(url));
      const date = dateFrom(a.title) ?? slugDate;
      if (!date) { console.error(`no date: ${url}`); failed++; continue; }
      if (date < SINCE) { done = true; continue; }
      load(fy(date)).set(url, { date, url, article_id: url.match(/Article\/(\d+)/)![1], title: a.title, paragraphs: a.paragraphs });
      save(fy(date)); fetched++;
      if (fetched % 25 === 0) console.log(`${fetched} fetched (latest ${date}), list page ${n}`);
    } catch (e) { console.error((e as Error).message); failed++; }
  }
  await sleep(DELAY);
}
console.log(`done: ${fetched} fetched, ${skipped} already saved, ${failed} failed. Files: ${OUT}`);
