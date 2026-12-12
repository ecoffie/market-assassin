/**
 * Versioned response cache for live-API replays (Data Core harness plan, phase 0, rule 5).
 *
 * The old replay cache (scripts/incumbent-eval/replay-followon-matcher.mts, out/replay-cache.json) keyed responses by
 * raw URL + body with no version, stored 4xx answers, and silently went to the live API on a miss. On 2026-12-11 a cache
 * filled by older lookup code replayed stale "not found" answers and made two sessions' re-runs disagree (12 vs 14 right
 * on the same inputs). This module:
 * - keys every entry by sha256(version + method + url + body), so a cache filled by other code is never reused;
 * - stores only 2xx responses with a non-empty body (a miss is re-asked next time, never replayed);
 * - in replay-only mode, throws on a miss instead of going live, so a "reproduced" run really used frozen inputs;
 * - reports hits, live calls, uncached answers and a digest of the cache, so two runs can be compared.
 */
import { createHash } from 'node:crypto';

/** Bump when the code that fills the cache changes what it asks for or how it reads answers. */
export const REPLAY_CACHE_VERSION = 'usaspending-replay-v2';

export interface CacheEntry { status: number; body: string }
export type ReplayCache = Record<string, CacheEntry>;

export class ReplayCacheMiss extends Error {}

export function cacheKey(url: string, init: { method?: string; body?: unknown } | undefined, version = REPLAY_CACHE_VERSION): string {
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = typeof init?.body === 'string' ? init.body : '';
  return createHash('sha256').update(`${version}\n${method}\n${url}\n${body}`).digest('hex');
}

/** Only a successful, non-empty answer may be replayed. */
export function cacheable(status: number, body: string): boolean {
  return status >= 200 && status < 300 && body.trim() !== '';
}

/** Order-independent digest of the cache contents (printed in run summaries). */
export function cacheDigest(cache: ReplayCache): string {
  const h = createHash('sha256');
  for (const k of Object.keys(cache).sort()) h.update(`${k}\n${cache[k].status}\n${cache[k].body}\n`);
  return h.digest('hex');
}

export interface ReplayStats { hits: number; live: number; uncached: number }

export function makeReplayFetch(opts: {
  cache: ReplayCache;
  replayOnly: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  version?: string;
  maxAttempts?: number;
  /** Per-attempt abort timeout; a fresh signal is created for every attempt. */
  attemptTimeoutMs?: number;
}): { fetch: typeof fetch; stats: ReplayStats } {
  const stats: ReplayStats = { hits: 0, live: 0, uncached: 0 };
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const maxAttempts = opts.maxAttempts ?? 5;
  const attemptTimeoutMs = opts.attemptTimeoutMs ?? 60_000;
  const replayFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = cacheKey(url, init as { method?: string; body?: unknown } | undefined, opts.version);
    const hit = opts.cache[key];
    if (hit && typeof hit.body === 'string' && cacheable(hit.status, hit.body)) { stats.hits++; return new Response(hit.body, { status: hit.status }); }
    if (opts.replayOnly) throw new ReplayCacheMiss(`--replay-only: no cached answer for ${(init?.method ?? 'GET').toUpperCase()} ${url}`);
    for (let attempt = 1; ; attempt++) {
      let r: Response | null = null;
      const fresh = AbortSignal.timeout(attemptTimeoutMs);
      const signal = init?.signal ? AbortSignal.any([init.signal, fresh]) : fresh;
      try { r = await doFetch(url, { ...init, signal }); } catch (err) { if (attempt >= maxAttempts) throw err; }
      const retryable = !r || r.status === 429 || r.status >= 500;
      if (r && (!retryable || attempt >= maxAttempts)) {
        stats.live++;
        const body = await r.text();
        if (cacheable(r.status, body)) opts.cache[key] = { status: r.status, body };
        else stats.uncached++;
        return new Response(body, { status: r.status });
      }
      await sleep(2000 * 2 ** (attempt - 1));
    }
  }) as typeof fetch;
  return { fetch: replayFetch, stats };
}
