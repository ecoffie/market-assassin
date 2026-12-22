/**
 * Warm the CDN copy of every sitemap child right after a production deploy.
 * A deploy empties Vercel's cache, and the big children take 12-19 s to rebuild, so without this
 * the first crawler after each deploy waits that long. Used by scripts/warm-sitemaps.mts.
 */
const XML_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

/** The sitemap children an index lists, limited to this origin, each once, in index order. */
export function childSitemapUrls(indexXml: string, origin: string): string[] {
  const seen = new Set<string>();
  for (const m of indexXml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const url = m[1].replace(/&(amp|lt|gt|quot|apos);/g, (e) => XML_ENTITIES[e]);
    if (url.startsWith(`${origin}/`) && /\.xml$/.test(url)) seen.add(url);
  }
  return [...seen];
}

export interface WarmResult { url: string; ok: boolean; status: number | null; attempts: number; ms: number }
type Fetcher = (url: string) => Promise<{ status: number; text: () => Promise<string> }>;

/** Ask for each URL in turn (one at a time, to keep load on the database low), retrying failures. */
export async function warmSitemaps(
  urls: string[],
  fetcher: Fetcher,
  { attempts = 3, retryDelayMs = 20_000 }: { attempts?: number; retryDelayMs?: number } = {},
): Promise<WarmResult[]> {
  const results: WarmResult[] = [];
  for (const url of urls) {
    const started = Date.now();
    let status: number | null = null;
    let tries = 0;
    while (tries < attempts) {
      tries++;
      try {
        const res = await fetcher(url);
        await res.text(); // read the body so the full response is generated and cached
        status = res.status;
      } catch {
        status = null;
      }
      if (status === 200) break;
      if (tries < attempts && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    }
    results.push({ url, ok: status === 200, status, attempts: tries, ms: Date.now() - started });
  }
  return results;
}

/**
 * Poll until production serves the pushed commit. A failed read is "not known yet": it is logged
 * and retried, never read as "not deployed". Returns false once deadlineMs passes.
 */
export async function waitForCommit(
  read: () => Promise<{ live: boolean; state: string }>,
  {
    deadlineMs = 40 * 60_000,
    intervalMs = 60_000,
    log = console.log,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  }: {
    deadlineMs?: number;
    intervalMs?: number;
    log?: (line: string) => void;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<boolean> {
  const deadline = now() + deadlineMs;
  for (;;) {
    let state: string;
    try {
      const r = await read();
      if (r.live) return true;
      state = r.state;
    } catch (e) {
      state = `read failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    log(`waiting (${state})`);
    if (now() > deadline) return false;
    await sleep(intervalMs);
  }
}
