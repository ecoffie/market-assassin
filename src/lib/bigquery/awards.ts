/**
 * Award-level queries — powers /awards landing page + /awards/[id]
 * detail pages.
 *
 * Awards are the most granular USAspending entity. The `awards` table
 * has 63M transactions; we surface a curated slice publicly:
 *   - Landing page: latest 50 dollar-bearing awards
 *   - Detail pages: top 10K awards by obligation amount get their own
 *     URL (these are the awards search engines actually rank for)
 */
import { BQ_TABLES, getTableLastModified } from './client';
import { dedupeInFlight } from '@/lib/seo/dedupe-in-flight';
import { bqUnavailable, queryCached, DATA_VERSION } from './cache';
import { kv } from '@vercel/kv';
import { seoLiveBqEnabled } from '@/lib/seo/live-bq';
import { allowAwardColdLookup } from '@/lib/seo/award-cold-budget';
import { recordColdOutcome } from '@/lib/seo/lookup-metrics';
import { currentFederalFiscalYear } from '@/lib/contractor/award-history-shape';

export interface AwardListRow {
  award_id: string;
  piid: string | null;
  recipient_uei: string;
  recipient_name: string;
  awarding_agency: string | null;
  awarding_office: string | null;
  naics_code: string | null;
  naics_description: string | null;
  obligation_amount: number;
  action_date: string;
  description: string | null;
}

export interface AwardDetailRow extends AwardListRow {
  pop_start_date: string | null;
  pop_end_date: string | null;
  pop_state: string | null;
  pop_city: string | null;
  pop_country: string | null;
  set_aside: string | null;
  contract_pricing_type: string | null;
  awarding_sub_agency: string | null;
  funding_agency: string | null;
  funding_office: string | null;
  psc_code: string | null;
  psc_description: string | null;
  parent_uei: string | null;
  parent_name: string | null;
  cage_code: string | null;
  recipient_state: string | null;
  recipient_city: string | null;
  fiscal_year: number;
}

/** queryCached keys for the /awards landing lists — one definition for reader, page and materializer. */
export const awardListKey = (kind: 'latest' | 'largest', limit: number) => `awards:${kind}:${limit}`;

/**
 * Latest N awards across all agencies, dollar-bearing only.
 * Powers /awards landing page table.
 */
/**
 * `opts.liveBq` is for the scheduled materializer (/api/cron/seo-materialize) ONLY: this query
 * scans ~10-15 GB and must never run from a page request. Pages read cache-only and answer 5xx
 * when the materialized list is missing.
 */
export async function getLatestAwards(limit = 50, opts: { liveBq?: boolean; forceRefresh?: boolean } = {}): Promise<AwardListRow[]> {
  return queryCached<AwardListRow>({
    cacheOnly: !opts.liveBq,
    forceRefresh: opts.forceRefresh,
    cacheKey: awardListKey('latest', limit),
    // Even with the fiscal_year >= currentYear-1 filter, ORDER BY
    // action_date DESC on dollar-bearing rows scans the recent
    // partitions fully (~10-15 GB). Cache hit cost is zero —
    // queryCached + KV means this runs once per 24h max.
    maximumBytesBilled: String(20 * 1024 * 1024 * 1024),
    query: `
      SELECT
        award_id,
        piid,
        recipient_uei,
        recipient_name,
        awarding_agency,
        awarding_office,
        naics_code,
        naics_description,
        obligation_amount,
        CAST(action_date AS STRING) AS action_date,
        description
      FROM ${BQ_TABLES.awards}
      WHERE obligation_amount > 0
        AND fiscal_year >= ${currentFederalFiscalYear() - 1}
      ORDER BY action_date DESC
      LIMIT @limit
    `,
    params: { limit },
  });
}

/**
 * Top N awards by single-action obligation amount, all-time.
 * Used both for the landing page "Largest Awards" section AND for
 * generateStaticParams on /awards/[id] (so the top 10K are
 * prerendered/sitemapped).
 */
/** Same contract as getLatestAwards: ~17 GB scan, materializer-only live reads. */
export async function getLargestAwards(limit = 50, opts: { liveBq?: boolean; forceRefresh?: boolean } = {}): Promise<AwardListRow[]> {
  return queryCached<AwardListRow>({
    cacheOnly: !opts.liveBq,
    forceRefresh: opts.forceRefresh,
    cacheKey: awardListKey('largest', limit),
    // Full-table sort by obligation_amount across 63M rows scans
    // ~17 GB. Bumped from default 5 GiB. Cache hit cost is zero,
    // and KV TTL is 7 days so this runs ~weekly.
    maximumBytesBilled: String(20 * 1024 * 1024 * 1024),
    query: `
      SELECT
        award_id,
        piid,
        recipient_uei,
        recipient_name,
        awarding_agency,
        awarding_office,
        naics_code,
        naics_description,
        obligation_amount,
        CAST(action_date AS STRING) AS action_date,
        description
      FROM ${BQ_TABLES.awards}
      WHERE obligation_amount > 0
      ORDER BY obligation_amount DESC
      LIMIT @limit
    `,
    params: { limit },
  });
}

export type AwardLookup =
  | { state: 'hit'; award: AwardDetailRow }
  | { state: 'missing'; award: null }       // BigQuery answered: no such award
  | { state: 'unavailable'; award: null };  // not cached and not looked up — NOT "not found"

/**
 * One award detail by award_id. Powers /awards/[id].
 *
 * Warm KV first (free). On a cold miss, look it up live when ENABLE_SEO_LIVE_BQ is on OR the
 * daily cold budget (src/lib/seo/award-cold-budget.ts) has room — the lookup is partition-
 * pruned (~10 MB billed) and caches 90 days, positive or negative. Before 2026-11-12 a cold
 * miss returned null and the page said "Award Not Found" for real contracts (25K visitors/28d).
 *
 * generateMetadata + the page body share ONE lookup (and one budget unit) per request through
 * dedupeInFlight. React cache() was relied on here and was measured NOT to dedupe those two
 * renders in production (2026-11-12, contractor pages: 2 budget units per cold request).
 * `allowCold:false` (OG image) never spends budget.
 */
export const getAwardLookup = dedupeInFlight(
  (awardId: string, allowCold: boolean = true) => `award:${awardId}:${allowCold !== false}`,
  async (awardId: string, allowCold: boolean = true): Promise<AwardLookup> => {
  if (!isValidAwardId(awardId)) return { state: 'missing', award: null };
  const cacheKey = `awards:detail:${awardId}`;
  const run = (cacheOnly: boolean) => queryCached<AwardDetailRow>({
    cacheKey,
    cacheOnly,
    // Live reads skip the KV read: a legacy cached [] must not answer for BigQuery.
    forceRefresh: !cacheOnly,
    cacheEmpty: false,
    maximumBytesBilled: String(100 * 1024 * 1024),
    query: `
      SELECT
        award_id,
        piid,
        recipient_uei,
        recipient_name,
        parent_uei,
        parent_name,
        cage_code,
        recipient_city,
        recipient_state,
        awarding_agency,
        awarding_sub_agency,
        awarding_office,
        funding_agency,
        funding_office,
        naics_code,
        naics_description,
        psc_code,
        psc_description,
        contract_pricing_type,
        set_aside,
        obligation_amount,
        CAST(action_date AS STRING) AS action_date,
        CAST(pop_start_date AS STRING) AS pop_start_date,
        CAST(pop_end_date AS STRING) AS pop_end_date,
        pop_state,
        pop_city,
        pop_country,
        fiscal_year,
        description
      FROM ${BQ_TABLES.awardDetailLookup}
      WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@id), 1024) + 1024, 1024)
        AND award_id = @id
      LIMIT 1
    `,
    params: { id: awardId },
  });
  // Positive answers stay in the shared 90-day cache. NEGATIVE answers do not (cacheEmpty:false):
  // award_detail_lookup is a derived table rebuilt by hand after ingests, and on 2026-11-13 it
  // stopped at 2026-04-23 while the warehouse ran to 2026-11-04 — so "not found" mostly meant
  // "newer than the lookup table", and the old 90-day negative cache turned each of those into a
  // 404 that outlived the rebuild by months. Negatives now live in their own record, expire in 7
  // days, and are tied to the table's build time (see readNegative/writeNegative below).
  let rows = await run(true);
  if (rows.length) return { state: 'hit', award: rows[0] };
  // A cached [] under the positive key is a LEGACY 90-day negative written before this change.
  // It is not trusted: fall through to the versioned negative record instead.
  const lookupBuild = await awardLookupBuildVersion();
  const neg = await readNegative(awardId);
  if (neg && (lookupBuild === null || neg.build === lookupBuild)) {
    return { state: 'missing', award: null }; // confirmed against THIS build of the table
  }
  if (allowCold && (seoLiveBqEnabled() || (await allowAwardColdLookup(awardId)))) {
    rows = await run(false);
    if (rows.length) { await recordColdOutcome('award', 'found'); return { state: 'hit', award: rows[0] }; }
    if (!bqUnavailable(cacheKey, 0)) {
      // The query ran and found nothing: a confirmed absence for this build of the table.
      await writeNegative(awardId, cacheKey, lookupBuild);
      await recordColdOutcome('award', 'missing');
      return { state: 'missing', award: null };
    }
    await recordColdOutcome('award', 'failed');
  }
  // Not looked up (budget spent) or the query FAILED: unknown, never "missing".
  return { state: 'unavailable', award: null };
  },
);

/** How long a confirmed "no such award" is trusted, even when the table build is unchanged. */
export const AWARD_NEGATIVE_TTL_SECONDS = 7 * 24 * 60 * 60;
const negativeKey = (awardId: string) => `bq:${DATA_VERSION}:awards:detail-missing:v1:${awardId}`;

let buildMemo: { value: string | null; at: number } | null = null;
const BUILD_MEMO_MS = 10 * 60 * 1000;

/**
 * award_detail_lookup's last rebuild time (table metadata, memoized 10 min). A negative recorded
 * against an older build is stale the moment the table is rebuilt. null = unknown → TTL alone.
 */
export async function awardLookupBuildVersion(now = Date.now()): Promise<string | null> {
  if (buildMemo && now - buildMemo.at < BUILD_MEMO_MS) return buildMemo.value;
  const value = await getTableLastModified('award_detail_lookup');
  buildMemo = { value, at: now };
  return value;
}
/** Test hook. */
export function resetAwardLookupBuildMemo(): void {
  buildMemo = null;
}

async function readNegative(awardId: string): Promise<{ build: string | null } | null> {
  try {
    const v = await kv.get<{ build: string | null }>(negativeKey(awardId));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null; // unreadable → not a confirmed absence
  }
}

async function writeNegative(awardId: string, positiveCacheKey: string, build: string | null): Promise<void> {
  try {
    await kv.set(negativeKey(awardId), { build, at: new Date().toISOString() }, { ex: AWARD_NEGATIVE_TTL_SECONDS });
    // Retire any legacy 90-day [] under the positive key so it cannot be mistaken for knowledge.
    await kv.del(`bq:${DATA_VERSION}:${positiveCacheKey}`);
  } catch (err) {
    console.warn('[awards] negative-cache write failed:', err instanceof Error ? err.message : err);
  }
}

/** Back-compat: the award, or null when missing OR unknown. Prefer getAwardLookup. */
export async function getAwardById(awardId: string, allowCold = true): Promise<AwardDetailRow | null> {
  return (await getAwardLookup(awardId, allowCold)).award;
}

/**
 * Look up the canonical award_id for a given PIID.
 *
 * Powers /contracts/[piid] — the URL pattern searchers actually type
 * (e.g. "n0018925fz703"). A PIID can appear on multiple transactions
 * (the award + modifications); piid_lookup pre-resolves each PIID to the
 * award_id carrying the largest total obligation (see build-derived.sql).
 *
 * Reads the clustered-by-piid_upper piid_lookup table, so a cold lookup
 * scans ~MB instead of the ~830 MB full-table scan the old
 * `WHERE UPPER(piid)=@x` on the awards table cost. Case-insensitive:
 * GSC traffic comes in lowercase, and the lookup key is UPPER(TRIM(piid)).
 *
 * Invalid/garbage PIIDs (bot probes) are rejected before BQ. Not-found
 * PIIDs are negatively cached (queryCached writes the empty [] to KV), so
 * a repeated bogus PIID costs nothing after the first miss.
 */
export async function getAwardIdByPiid(piid: string): Promise<{
  award_id: string;
  piid: string;
  recipient_name: string;
} | null> {
  const norm = normalizePiid(piid);
  if (!norm) return null;
  const rows = await queryCached<{
    award_id: string;
    piid: string;
    recipient_name: string;
  }>({
    cacheKey: `awards:by-piid:${norm}`,
    // Opt INTO live BQ on a cold miss. The SEO-safe queryCached default
    // (cacheOnly:true) returns [] on a miss to block crawler-driven cold
    // scans — but that silently dead-ended every un-warmed PIID redirect to
    // /awards, killing the contract-number organic traffic this route exists
    // to capture (GSC: PIID searches ranking pos 2-4). This lookup is exactly
    // the case the guard is meant to permit: a hash-bucket-pruned ~4.5 MB
    // read, hard-capped at 100 MiB below, resolving ONE PIID and cached 90d
    // after. It is not the 4.86 GB full-table scan that caused the cost spike.
    // Gated behind the SEO live-BQ switch (default OFF) so crawler cold-scans
    // don't drain the BQ daily quota; a cold PIID 404s until ENABLE_SEO_LIVE_BQ=1.
    cacheOnly: !seoLiveBqEnabled(),
    // Hash-partitioned lookup: the `bucket = MOD(...)` filter prunes to ONE of
    // 1024 partitions so a cold read scans ~4.5 MB (measured 10 MB billed)
    // instead of the ~4.86 GB an unpartitioned scan cost. BQ computes the hash
    // from @piid. 100 MiB cap is a generous hard ceiling.
    maximumBytesBilled: String(100 * 1024 * 1024),
    query: `
      SELECT award_id, piid, recipient_name
      FROM ${BQ_TABLES.piidLookup}
      WHERE bucket = MOD(MOD(FARM_FINGERPRINT(@piid), 1024) + 1024, 1024)
        AND piid_upper = @piid
      LIMIT 1
    `,
    params: { piid: norm },
  });
  if (!rows[0]) return null;
  return {
    award_id: rows[0].award_id,
    piid: rows[0].piid,
    recipient_name: rows[0].recipient_name,
  };
}

/**
 * Normalize + validate a PIID from a URL before it ever touches BQ/KV.
 * Returns the canonical UPPER(TRIM(piid)) form, or null if it can't be a
 * real PIID. Guards against bot-minted garbage creating unbounded KV keys
 * and pointless (if now-cheap) BQ misses. Real federal PIIDs are short
 * alphanumeric strings (mostly <= 30 chars) with a limited punctuation set.
 */
function normalizePiid(raw: string): string | null {
  if (!raw) return null;
  const norm = raw.trim().toUpperCase();
  if (norm.length < 3 || norm.length > 40) return null;
  // PIIDs are alphanumeric with occasional hyphens/underscores. Anything
  // with slashes, spaces, dots, or other chars is a crawler artifact.
  if (!/^[A-Z0-9_-]+$/.test(norm)) return null;
  return norm;
}

/** Award IDs are USAspending unique keys: bounded alphanumeric + _ and -. */
function isValidAwardId(raw: string): boolean {
  if (!raw) return false;
  return raw.length >= 3 && raw.length <= 120 && /^[A-Za-z0-9_-]+$/.test(raw);
}

/**
 * Slugs for the top 10K awards — fed to generateStaticParams so
 * each is prerendered as a stable URL in the sitemap.
 */
export async function getTopAwardIdsForStatic(limit = 10000): Promise<string[]> {
  const rows = await queryCached<{ award_id: string }>({
    cacheKey: `awards:top-ids:${limit}`,
    maximumBytesBilled: String(20 * 1024 * 1024 * 1024),
    ttlSeconds: 30 * 24 * 60 * 60, // 30d (this list is stable enough)
    query: `
      SELECT award_id
      FROM ${BQ_TABLES.awards}
      WHERE obligation_amount > 0
      ORDER BY obligation_amount DESC
      LIMIT @limit
    `,
    params: { limit },
  });
  return rows.map((r) => r.award_id).filter(Boolean);
}
