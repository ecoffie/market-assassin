/**
 * Cache layer for BigQuery query results.
 *
 * Pattern: SEO pages call queryCached() with a cache key + TTL.
 * - Hit: return cached JSON, no BQ call. ~30ms read.
 * - Miss: run BQ query, write to KV, return. ~500ms.
 *
 * Cache key strategy: include a DATA_VERSION constant. Bumping
 * DATA_VERSION after a fresh USASpending ingest invalidates every
 * cached entry without manual deletion or scan-and-delete.
 *
 * TTL: 90 days default. USASpending data changes slowly and we now
 * refresh QUARTERLY (Eric, June 2026 — aligns with the curated-source
 * quarterly cadence; monthly was 12 cache-wipe storms/yr, quarterly is 4).
 * A 90d TTL keeps results warm across a full quarter so Googlebot crawls
 * the long tail without forcing cold-miss BQ scans.
 *
 * Failure mode: if KV is down, fall back to direct BQ. Page is
 * slower but doesn't break. Errors are logged, not thrown.
 */
import { kv } from '@vercel/kv';
import { bqQuery, type BqQueryParams } from './client';
import { isLiveBigQueryBlocked } from './guard';

// Bump this string whenever the source data is refreshed (QUARTERLY
// ingest, schema change, derived-table rebuild). All cached keys
// become unreachable immediately — no scan-and-delete needed.
//
// ⚠️ COST WARNING (June 2026 spike, $2,075 — tasks/bigquery-cost-spike-2026-06.md):
// Bumping this WIPES 100% of the cache at once. The public SEO long-tail
// (/awards/[id], /contractors/[slug], /top/*, /agencies/*) then re-crawls into a
// COLD cache → thousands of cold-miss BQ scans → a cost storm. BEFORE you bump:
// (1) do it in a low-traffic window, (2) PRE-WARM the heavy/long-tail keys, and
// (3) watch BQ cost for 24h. A hard GCP daily query quota is the backstop.
// Bumped 2026-05-31 to invalidate KV cache after Round 2 subaward
// ingest brought subawards from 903K → 1,001,345 rows and added
// 340 new primes + 8,765 new subawardees to the rollups.
// Bumped 2026-06-01 (v3) alongside the piid_lookup / award_detail_lookup
// clustered tables — invalidates the old full-table-scan KV entries for
// awards:by-piid:* and awards:detail:* so resolved redirects re-populate
// from the new cheap lookups.
// Bumped 2026-08-30 (v4) after the guarded BQ awards ingest advanced warehouse
// MAX(action_date) 2026-08-11 → 2026-08-28. Measured: KV keys under v3-2026-06 still
// served pre-recovery rollups; live awards_serving_pages captured through 2026-08-11
// while upstream holds 2026-08-28. Bump orphans stale KV entries without scan-delete;
// awards-refresh picks up the new upstream on its next freshness-gated run.
export const DATA_VERSION = 'v4-2026-08-28';

// 90 days. We refresh QUARTERLY and bump DATA_VERSION on each refresh
// (which invalidates every key instantly), so TTL only governs how long a
// STALE-but-same-version result lives within a quarter. Longer TTL = far
// fewer cold-miss BQ scans (the agency breakdown alone was 82% of daily
// scan and helped exhaust the daily quota → 5xx + the June 2026 $2K spike).
// 90d means a page's heavy query runs at most ~once/quarter, with no
// accuracy cost between quarterly ingests.
const DEFAULT_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days

export interface QueryCacheOptions<T> extends BqQueryParams {
  cacheKey: string;
  ttlSeconds?: number;
  // If true, skip cache read (but still write). Useful for the
  // first request after a data refresh when caller knows the
  // cache is stale but DATA_VERSION wasn't bumped.
  forceRefresh?: boolean;
  // SEO-SAFE-BY-DEFAULT (June 2026, tasks/bigquery-cost-spike-2026-06.md):
  // When true (the DEFAULT), a cache MISS does NOT trigger a live BQ scan —
  // it returns [] so the public SEO long-tail (/awards, /contractors, /agencies,
  // /top) can NEVER drive a cold-miss BQ cost storm from crawler traffic.
  // Authenticated Mindy paths pass cacheOnly:false to opt INTO live BQ.
  // The dangerous direction (cold-scan) must be explicitly opted into.
  //
  // ⚠️ A COLD MISS IS NOT "NO DATA". An earlier version of this comment claimed
  // pages "stay indexable (render their empty/'updating' state on a cold miss)".
  // That assumption cost getmindy.ai ~86% of its search impressions between June
  // and August 2026: 11,772 /contractors/<x>/contracts pages rendered
  // "Showing contracts 1–0 of 0 total" under a title reading "29 Federal
  // Contracts ($399M)". Google saw eleven thousand pages contradicting their own
  // headlines and demoted the cluster (36,257 → 5,100 impressions/28d).
  //
  // The awards data was never missing — Senture's UEI has 330 real awards in BQ.
  // The cache was simply cold, and [] was indistinguishable from "genuinely zero".
  //
  // ALWAYS pair a cacheOnly read with bqUnavailable(key) and render an honest
  // unavailable state + noindex. Never render a zero you cannot prove.
  cacheOnly?: boolean;
  // When false, a live query that returns ZERO rows is not written to KV. For lookups where
  // "not found" can be a transient artifact (a derived table behind its source), so the caller
  // can record the negative itself with a short TTL and a version (see awards.ts). Default true.
  cacheEmpty?: boolean;
}

function buildKey(cacheKey: string): string {
  return `bq:${DATA_VERSION}:${cacheKey}`;
}

/**
 * Write rows into a queryCached() key WITHOUT going through BigQuery.
 *
 * For batch warmers only. The point is cost shape: warming N slugs by calling
 * the per-slug reader N times is N BigQuery scans, which is precisely the
 * pattern that exhausted the daily quota and took the authenticated Contractors
 * panel down (see src/lib/seo/live-bq.ts). A warmer can instead run ONE batched
 * scan for all N and prime each key from the result.
 *
 * Callers own correctness: the rows written here must be the same shape the
 * matching queryCached() reader expects, or a cache hit will deserialize into
 * the wrong type. Keep the cacheKey string identical to the reader's, version
 * suffix included.
 */
export async function primeCache<T>(
  cacheKey: string,
  rows: T[],
  ttlSeconds?: number,
): Promise<void> {
  await kv.set(buildKey(cacheKey), rows, { ex: ttlSeconds ?? DEFAULT_TTL_SECONDS });
}

/**
 * Keys whose most recent queryCached() call failed with no stale cache to cover it.
 * Bounded so a long-lived lambda cannot grow it without limit.
 */
const DEGRADED = new Map<string, string>();
const DEGRADED_MAX = 200;

function markDegraded(key: string, reason: string): void {
  // A mark describes the MOST RECENT call for the key (see bqDegraded). Clear the other kind,
  // or a stale mark from an earlier call in this lambda instance outranks the current answer.
  UNAVAILABLE.delete(key);
  if (DEGRADED.size >= DEGRADED_MAX) {
    const oldest = DEGRADED.keys().next().value;
    if (oldest !== undefined) DEGRADED.delete(oldest);
  }
  DEGRADED.set(key, reason);
}

/**
 * Did the last queryCached() for this key return [] because BQ FAILED, rather than because
 * the market is genuinely empty?
 *
 * Call it immediately after the await. A true means: do not render a zero, do not persist
 * this as a snapshot, do not conclude "Rule of Two not met". Say the data is unavailable.
 *
 *   const rows = await queryCached<Row>({ key, sql, ... });
 *   if (bqDegraded(key)) return { available: false };   // never a fabricated 0
 */
export function bqDegraded(key: string): boolean {
  return DEGRADED.has(key);
}

/** Why it degraded, for logs and error surfaces. */
export function bqDegradedReason(key: string): string | undefined {
  return DEGRADED.get(key);
}

/**
 * Keys whose most recent queryCached() returned [] because the cache was COLD and live
 * BQ was disabled — i.e. "we don't know", not "there is nothing". Separate from DEGRADED
 * (a real query failure) so logs and callers can tell the two apart.
 */
const UNAVAILABLE = new Map<string, string>();
const UNAVAILABLE_MAX = 200;

function markUnavailable(key: string, reason: string): void {
  // Same rule as markDegraded. Without this, a key that FAILED once in this instance (e.g.
  // during a quota exhaustion) read as 'failed' on every later cold cache-only read, so callers
  // that branch on failed-vs-unavailable skipped their recovery path (2026-11-12).
  DEGRADED.delete(key);
  if (UNAVAILABLE.size >= UNAVAILABLE_MAX) {
    const oldest = UNAVAILABLE.keys().next().value;
    if (oldest !== undefined) UNAVAILABLE.delete(oldest);
  }
  UNAVAILABLE.set(key, reason);
}

/** The four states a queryCached() result can be in. */
export type BqResultState =
  /** Cache hit with rows. Render them. */
  | 'hit'
  /** Cache hit that genuinely held zero rows. Safe to render "none". */
  | 'empty'
  /** Cache miss while live BQ is disabled. We do NOT know. noindex + honest state. */
  | 'unavailable'
  /** The query ran and failed. We do NOT know. noindex + honest state. */
  | 'failed';

/**
 * Classify the result of the queryCached() call that just completed for `key`.
 *
 * The whole point: `rows.length === 0` is ambiguous on its own. A page must never
 * render "0 contracts" for a cold cache, because that is a claim we cannot support —
 * and 11,772 pages doing exactly that cost getmindy.ai 86% of its impressions.
 *
 *   const rows = await queryCached<Row>({ cacheKey, query, params });
 *   const state = bqResultState(cacheKey, rows.length);
 *   if (state === 'unavailable' || state === 'failed') return renderUnavailable();
 */
export function bqResultState(cacheKey: string, rowCount: number): BqResultState {
  const key = buildKey(cacheKey);
  if (rowCount > 0) return 'hit';
  if (DEGRADED.has(key)) return 'failed';
  if (UNAVAILABLE.has(key)) return 'unavailable';
  return 'empty';
}

/**
 * True when the [] just returned means "we do not know" rather than "there is nothing".
 * The single check a page needs before deciding whether to index itself.
 */
export function bqUnavailable(cacheKey: string, rowCount: number): boolean {
  const s = bqResultState(cacheKey, rowCount);
  return s === 'unavailable' || s === 'failed';
}

/**
 * Does the awards cache hold ANY warm entry?
 *
 * Used by the sitemap to decide whether /contractors/<x>/contracts URLs are worth
 * asserting. Scans for a single awards-page key — one KV existence check, no BigQuery,
 * no per-URL cost.
 *
 * Returns false when the cache is cold, which is the correct conservative answer: an
 * omitted URL is recoverable on the next build, an asserted-but-broken one is what
 * demoted 11,772 pages.
 */
export async function awardsCacheHasEntries(): Promise<boolean> {
  try {
    const pattern = `bq:${DATA_VERSION}:rollup:*:awards-total:v2-m`;
    const found = await kv.scan(0, { match: pattern, count: 1 });
    const keys = Array.isArray(found) ? (found[1] as string[] | undefined) : undefined;
    return Array.isArray(keys) && keys.length > 0;
  } catch (err) {
    console.warn('[bq-cache] awardsCacheHasEntries probe failed:', err);
    return false;
  }
}

export async function queryCached<T = Record<string, unknown>>(
  opts: QueryCacheOptions<T>,
): Promise<T[]> {
  const key = buildKey(opts.cacheKey);
  const ttl = opts.ttlSeconds ?? DEFAULT_TTL_SECONDS;

  if (!opts.forceRefresh) {
    try {
      const cached = await kv.get<T[]>(key);
      if (cached !== null && cached !== undefined) {
        // A real answer: clear any mark left by an earlier cache-only miss in this instance,
        // or a cached "no such row" would keep reading as "unknown" (2026-11-12: /awards pages
        // for nonexistent ids said "loading" forever instead of "not found").
        UNAVAILABLE.delete(key);
        DEGRADED.delete(key);
        return cached;
      }
    } catch (err) {
      // KV failure shouldn't crash the page — just log and fall through to BQ
      console.warn(`[bq-cache] KV read failed for ${key}:`, err);
    }
  }

  // Cache MISS. SEO-safe default: unless the caller explicitly opted into live
  // BQ (cacheOnly === false), do NOT cold-scan — return the graceful empty path.
  // This is what stops crawler-driven cold misses from costing BQ money.
  //
  // The [] is MARKED so callers can tell it apart from a genuine zero-row result.
  // Without this mark the two are identical, which is the bug that demoted 11,772
  // contractor pages. See the cacheOnly docs above.
  const cacheOnly = opts.cacheOnly ?? true;
  if (cacheOnly) {
    markUnavailable(key, 'cache-miss-while-live-bq-disabled');
    console.warn(`[bq-cache] COLD MISS (live BQ disabled) for ${key} — caller must noindex`);
    return [];
  }

  // ── DEGRADED SIGNAL ────────────────────────────────────────────────────────────────
  // Set when a BQ query failed AND no stale cache could cover it, so the [] being returned
  // is an ABSENCE OF KNOWLEDGE, not a measured zero. Deliberately a side-channel: changing
  // the T[] return type would touch 14 call sites, and a partial migration would leave the
  // dangerous ones silently unconverted — the same failure that left the 5-digit NAICS fix
  // on 1 of 3 lines earlier today.
  //
  // Request-scoped by key so a caller can ask about exactly the query it just ran.
  // Read it IMMEDIATELY after the await; it is not durable state.
  // ──────────────────────────────────────────────────────────────────────────────────
  // Log only MISS+BQ events so we have visibility into cost-bearing
  // queries without spamming logs on every cache HIT (which is the
  // overwhelming majority on warm contractor pages).
  const tBq = Date.now();
  let rows: T[];
  try {
    rows = await bqQuery<T>(opts);
  } catch (err) {
    // The execution guard (./guard.ts) refused live BigQuery: `next build`, or the unit suite
    // without RUN_LIVE_BQ_TESTS. Same contract as a cache-only cold miss: serve stale if KV has
    // it, else mark UNAVAILABLE (callers noindex) and return []. Never cached, never logged as a
    // BigQuery failure (the guard already logs one line per operation).
    if (isLiveBigQueryBlocked(err)) {
      try {
        const stale = await kv.get<T[]>(key);
        if (stale !== null && stale !== undefined) return stale;
      } catch { /* KV unavailable — fall through */ }
      markUnavailable(key, 'live-bq-blocked');
      return [];
    }
    // BQ can fail hard — most importantly "Custom quota exceeded"
    // (daily QueryUsagePerDay cap), which previously 500'd every
    // contractor page once the quota was hit. Degrade gracefully:
    //   1. Serve a stale/long-lived cached copy if one exists.
    //   2. Otherwise return [] so the page can render its empty/
    //      "temporarily unavailable" state instead of crashing.
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[bq-cache] BQ query failed for ${key}: ${msg}`);
    try {
      const stale = await kv.get<T[]>(key);
      if (stale !== null && stale !== undefined) {
        console.warn(`[bq-cache] serving STALE cache for ${key} after BQ failure`);
        // A forced re-read exists to replace this answer. When it failed, a cached [] is still "we do not know".
        if (opts.forceRefresh && Array.isArray(stale) && stale.length === 0) markDegraded(key, msg);
        return stale;
      }
    } catch { /* KV also down — fall through to empty */ }
    // DEGRADED, not empty. `[]` here is indistinguishable from "this market really has no
    // rows", and callers have rendered it as fact: market-research scores every firm
    // registered_only -> capableDepth 0 -> ruleOfTwoMet:false (a set-aside determination made
    // on a quota error), and market-scanner has persisted an all-zero payload as its
    // LAST-GOOD snapshot, later served under an "as of {time}" banner.
    //
    //
    // Exhausting the project's custom QueryUsagePerDay override (mutable GCP
    // configuration — do not hardcode the live ceiling here) makes this a
    // project-wide, day-long failure mode, not a rare blip — client.ts documents
    // that exhausting it makes EVERY query fail instantly.
    //
    // Return type stays T[] so all 14 callers keep working unchanged. Callers that must not
    // fabricate a zero read the side-channel below.
    markDegraded(key, msg);
    return [];
  }
  console.log(`[bq-miss] ${key}  (${Date.now() - tBq}ms, ${Array.isArray(rows) ? rows.length : '?'} rows)`);

  DEGRADED.delete(key);   // a successful run clears any prior degraded mark
  UNAVAILABLE.delete(key); // ...and any cache-only miss mark from earlier in this instance

  if (opts.cacheEmpty === false && Array.isArray(rows) && rows.length === 0) return rows;
  try {
    await kv.set(key, rows, { ex: ttl });
  } catch (err) {
    console.warn(`[bq-cache] KV write failed for ${key}:`, err);
  }

  return rows;
}
