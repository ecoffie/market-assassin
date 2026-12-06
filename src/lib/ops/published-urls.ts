/**
 * Daily published-URL check (Agent 4, 2026-11-29: getmindy.ai/trust and /security were 404 while printed on a deck).
 *
 * docs/ops/published-urls.txt lists every URL we print. Each is fetched with redirects followed (max 5) and must end
 * on its expected status (default 200). Results are pass / fail / unknown:
 *   fail     the site answered with the wrong final status (or a redirect loop / too many redirects)
 *   unknown  no answer (network, timeout) or Vercel's firewall answered instead of the app (x-vercel-mitigated),
 *            after retries. Never reported as a failure.
 *
 * The list is repo-controlled, so any https host may appear (e.g. a connector directory page); still GET only, no
 * credentials, no request body. Network calls are injected so every path is unit-tested.
 */
import { isFirewallResponse } from '@/lib/release/prod-check';

export const DEFAULT_BASE = 'https://getmindy.ai';
export const MAX_REDIRECTS = 5;

export interface PublishedUrl { line: number; url: string; expect: number }
export interface UrlResult {
  url: string;
  expect: number;
  status: 'pass' | 'fail' | 'unknown';
  final_status: number | null;
  /** Each hop: "308 → https://getmindy.ai/x". */
  chain: string[];
  reason: string | null;
}

export function parsePublishedUrls(text: string, base = DEFAULT_BASE): { urls: PublishedUrl[]; errors: string[] } {
  const urls: PublishedUrl[] = [];
  const errors: string[] = [];
  text.replace(/\r\n/g, '\n').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const [target, code, ...rest] = line.split(/\s+/);
    if (rest.length) { errors.push(`line ${i + 1}: expected "URL [status]" — ${line}`); return; }
    let u: URL;
    try { u = new URL(target!, base); } catch { errors.push(`line ${i + 1}: not a URL — ${line}`); return; }
    if (u.protocol !== 'https:' || u.username || u.password) { errors.push(`line ${i + 1}: must be https without credentials — ${line}`); return; }
    if (code !== undefined && !/^[1-5]\d\d$/.test(code)) { errors.push(`line ${i + 1}: status must be 3 digits — ${line}`); return; }
    urls.push({ line: i + 1, url: u.toString(), expect: code ? Number(code) : 200 });
  });
  return { urls, errors };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const UA = 'mindy-published-url-check/1 (+daily; read-only)';
const TIMEOUT_MS = 15_000;
export const FIREWALL_BACKOFF_MS = [5_000, 15_000, 30_000];

async function fetchOnce(fetchImpl: FetchLike, url: string): Promise<Response | 'timeout' | 'network_error'> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    return await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': UA, 'cache-control': 'no-cache' } });
  } catch (e) {
    return (e as Error)?.name === 'AbortError' ? 'timeout' : 'network_error';
  } finally {
    clearTimeout(t);
  }
}

export async function checkPublishedUrl(
  item: PublishedUrl,
  fetchImpl: FetchLike = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<UrlResult> {
  const chain: string[] = [];
  const seen = new Set<string>();
  let url = item.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (seen.has(url)) return { url: item.url, expect: item.expect, status: 'fail', final_status: null, chain, reason: `redirect loop at ${url}` };
    seen.add(url);
    let res = await fetchOnce(fetchImpl, url);
    for (const wait of FIREWALL_BACKOFF_MS) {
      if (typeof res === 'string' || !isFirewallResponse({ mitigated: res.headers.get('x-vercel-mitigated') })) break;
      await sleep(wait);
      res = await fetchOnce(fetchImpl, url);
    }
    if (typeof res === 'string') return { url: item.url, expect: item.expect, status: 'unknown', final_status: null, chain, reason: res };
    const mitigated = res.headers.get('x-vercel-mitigated');
    if (mitigated) return { url: item.url, expect: item.expect, status: 'unknown', final_status: res.status, chain, reason: `Vercel firewall (${mitigated})` };
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc && res.status !== item.expect) {
      let next: string;
      try { next = new URL(loc, url).toString(); } catch { return { url: item.url, expect: item.expect, status: 'fail', final_status: res.status, chain, reason: `bad Location header` }; }
      chain.push(`${res.status} → ${next}`);
      url = next;
      continue;
    }
    if (res.status === item.expect) return { url: item.url, expect: item.expect, status: 'pass', final_status: res.status, chain, reason: null };
    if (res.status === 429 || res.status >= 500) return { url: item.url, expect: item.expect, status: res.status >= 500 ? 'fail' : 'unknown', final_status: res.status, chain, reason: res.status === 429 ? 'throttled' : `server error ${res.status}` };
    return { url: item.url, expect: item.expect, status: 'fail', final_status: res.status, chain, reason: `got ${res.status}, expected ${item.expect}` };
  }
  return { url: item.url, expect: item.expect, status: 'fail', final_status: null, chain, reason: `more than ${MAX_REDIRECTS} redirects` };
}

/** Sequential on purpose: a burst of parallel requests is exactly what trips the firewall challenge. */
export async function checkPublishedUrls(items: PublishedUrl[], fetchImpl: FetchLike = fetch, sleep?: (ms: number) => Promise<void>): Promise<UrlResult[]> {
  const out: UrlResult[] = [];
  for (const it of items) out.push(await checkPublishedUrl(it, fetchImpl, sleep));
  return out;
}

export function alertHtml(results: UrlResult[], checkedAt: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const rows = results.filter((r) => r.status === 'fail')
    .map((r) => `<li><strong>${esc(r.url)}</strong>: ${esc(r.reason || 'failed')}${r.chain.length ? ` (via ${esc(r.chain.join(', '))})` : ''}</li>`).join('');
  return `<p>A published URL is broken (${esc(checkedAt)}). These are printed on decks, leave-behinds, emails or the pricing page.</p><ul>${rows}</ul>`
    + '<p>List: docs/ops/published-urls.txt</p>';
}
