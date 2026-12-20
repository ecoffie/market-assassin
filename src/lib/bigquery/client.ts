/**
 * BigQuery client for USASpending data.
 *
 * Auth model: in local dev, uses Application Default Credentials
 * (ADC) from `gcloud auth application-default login`. In Vercel,
 * uses a service account JSON parsed from GCP_SA_JSON env var
 * (paste the entire JSON blob).
 *
 * Cost model: BigQuery charges $6.25/TB scanned. Our tables are
 * partitioned by fiscal_year and clustered by recipient_uei +
 * recipient_name. A typical contractor query scans <100MB, costs
 * fractions of a cent. The cache wrapper (queryCached) sits in
 * front so we don't repeat the same query for every page view.
 */
import { BigQuery, type BigQueryOptions } from '@google-cloud/bigquery';
import { assertLiveBigQueryAllowed } from './guard';
import { GcpSaJsonParseError } from './credential-error';

const PROJECT_ID = 'market-assasin';
const DATASET = 'usaspending';

let _client: BigQuery | null = null;

type BigQueryRetryError = Error & {
  code?: number;
  errors?: Array<{ reason?: string; message?: string }>;
};

/**
 * QueryUsagePerDay is a hard project-wide daily limit, not transient pressure.
 * Retrying it can only create more failed jobs and hide the original caller.
 */
export function isBigQueryQuotaExceeded(err: BigQueryRetryError): boolean {
  if (/QueryUsagePerDay|Custom quota exceeded|quotaExceeded/i.test(err.message || '')) {
    return true;
  }
  return (err.errors ?? []).some((item) =>
    item.reason === 'quotaExceeded'
    || /QueryUsagePerDay|Custom quota exceeded|quotaExceeded/i.test(item.message || ''),
  );
}

/**
 * Per-job maximumBytesBilled refusal is terminal. Retrying it re-issues the
 * same over-ceiling scan and can only add failed jobs.
 */
export function isBigQueryBytesBilledExceeded(err: BigQueryRetryError): boolean {
  if (/bytes billed|maximumBytesBilled|bytesBilledLimitExceeded/i.test(err.message || '')) {
    return true;
  }
  return (err.errors ?? []).some((item) =>
    item.reason === 'bytesBilledLimitExceeded'
    || /bytes billed|maximumBytesBilled/i.test(item.message || ''),
  );
}

/**
 * Mirrors @google-cloud/common's default retry predicate except that hard
 * quotaExceeded and maximumBytesBilled failures are terminal. Transient 429/5xx
 * and rate-limit responses retain the SDK's normal bounded retry behavior.
 */
export function shouldRetryBigQueryError(err: BigQueryRetryError): boolean {
  if (isBigQueryQuotaExceeded(err)) return false;
  if (isBigQueryBytesBilledExceeded(err)) return false;
  if ([408, 429, 500, 502, 503, 504].includes(Number(err.code))) return true;
  return (err.errors ?? []).some((item) =>
    item.reason === 'rateLimitExceeded'
    || item.reason === 'userRateLimitExceeded'
    || Boolean(item.reason?.includes('EAI_AGAIN')),
  );
}

function clientOptions(
  base: Pick<BigQueryOptions, 'projectId' | 'credentials'>,
): BigQueryOptions {
  return {
    ...base,
    retryOptions: {
      autoRetry: true,
      maxRetries: 3,
      retryableErrorFn: shouldRetryBigQueryError,
    },
  };
}

function parseSaJson(raw: string): Record<string, unknown> {
  // Accept three formats from env:
  //   1. Raw JSON (works when env doesn't mangle newlines)
  //   2. Base64-encoded JSON (safest for Vercel — no newline issues)
  //   3. JSON with escaped \n that need converting to real newlines
  //      (Vercel sometimes does this with multi-line PEM keys)
  const trimmed = raw.trim();
  try {
    if (trimmed.startsWith('{')) {
      // Try direct first, fall back to \n unescape for the private_key field
      try {
        return JSON.parse(trimmed);
      } catch {
        // Vercel can double-escape \n inside private_key
        return JSON.parse(trimmed.replace(/\\n/g, '\n'));
      }
    }
    // Assume base64
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
    return JSON.parse(decoded);
  } catch {
    // Never forward V8's JSON.parse message: it quotes the env value (the secret).
    throw new GcpSaJsonParseError();
  }
}

// Returns the client_email of the service account the BQ client is
// authenticating with — parsed the same way getClient() parses it.
// For diagnosing which principal needs dataset write access.
export function getServiceAccountEmail(): string {
  const raw = process.env.GCP_SA_JSON;
  if (!raw) return 'ADC (no GCP_SA_JSON)';
  try {
    return (parseSaJson(raw) as { client_email?: string }).client_email || 'no client_email in SA';
  } catch (e) {
    return `parse failed: ${e instanceof Error ? e.message : 'unknown'}`;
  }
}

function getClient(): BigQuery {
  // Fail closed before credentials are read: no live BigQuery during `next build`, or in the
  // unit suite without RUN_LIVE_BQ_TESTS=1 (see ./guard.ts). Checked on every call, not just
  // the first, so a client created earlier in the process cannot be reused during a build.
  assertLiveBigQueryAllowed('bigquery client');
  if (_client) return _client;
  // CI's zero-BigQuery build gate fails if this line ever appears in a build log.
  console.log('[bq-client] created');

  const saJson = process.env.GCP_SA_JSON;
  if (saJson) {
    // Vercel / production: service account from env. Tolerates raw JSON,
    // base64 JSON, or JSON with escaped \n in private_key.
    const credentials = parseSaJson(saJson) as { project_id?: string };
    _client = new BigQuery(clientOptions({
      projectId: credentials.project_id ?? PROJECT_ID,
      credentials: credentials as never,
    }));
  } else {
    // Local dev: Application Default Credentials
    _client = new BigQuery(clientOptions({ projectId: PROJECT_ID }));
  }
  return _client;
}

export const BQ_DATASET = `\`${PROJECT_ID}.${DATASET}\``;

/**
 * When a dataset table was last rebuilt (BigQuery table metadata — a free API call, not a query).
 * Used to VERSION cached negative lookups against derived tables like award_detail_lookup: a
 * "not found" recorded before the table was rebuilt must not outlive the rebuild.
 * Returns null on any failure; callers then fall back to TTL alone.
 */
/**
 * Atomically replace `dst` with a copy of `src` (same dataset) — a BigQuery COPY job with
 * WRITE_TRUNCATE: readers see either the old table or the new one, never a missing table, and copy
 * jobs are not billed. Partition/cluster specs must match (they do when both come from the same
 * CREATE). Used by the award lookup rebuild (src/lib/awards-ingest/lookup-rebuild.ts).
 */
export async function bqCopyTable(src: string, dst: string): Promise<void> {
  assertLiveBigQueryAllowed('bigquery copy');
  const ds = getClient().dataset(DATASET);
  const [job] = await ds.table(src).createCopyJob(ds.table(dst), { writeDisposition: 'WRITE_TRUNCATE' });
  await job.promise();
  const [meta] = await job.getMetadata();
  if (meta?.status?.errorResult) throw new Error(`copy ${src} -> ${dst} failed: ${meta.status.errorResult.message}`);
}

/** Row count from table metadata (free), or null when the table does not exist. */
export async function bqTableRows(table: string): Promise<number | null> {
  try {
    const [meta] = await getClient().dataset(DATASET).table(table).getMetadata();
    return Number(meta?.numRows ?? 0);
  } catch (err) {
    if ((err as { code?: number })?.code === 404) return null;
    throw err;
  }
}

export async function getTableLastModified(table: string): Promise<string | null> {
  try {
    const [meta] = await getClient().dataset(DATASET).table(table).getMetadata();
    const ms = Number(meta?.lastModifiedTime);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
  } catch (err) {
    console.warn(`[bq-client] table metadata unavailable for ${table}:`, err instanceof Error ? err.message : err);
    return null;
  }
}
export const BQ_TABLES = {
  awards: `\`${PROJECT_ID}.${DATASET}.awards\``,
  recipients: `\`${PROJECT_ID}.${DATASET}.recipients\``,
  // Contractor SEO pages read recipients_rollup_merged: one row per company,
  // built in build-derived.sql by (1) rolling per-UEI awards up to parent_uei,
  // then (2) collapsing same-normalized-name parent rollups (LOCKHEED MARTIN
  // CORP + CORPORATION → one). Column-compatible with the intermediate
  // recipients_rollup; carries child_ueis[] (the company's whole UEI set) for
  // filtering awards. This makes each prime ONE canonical page with its full
  // footprint instead of several scattered/duplicate pages.
  recipientsRollup: `\`${PROJECT_ID}.${DATASET}.recipients_rollup_merged\``,
  recipientExecutives: `\`${PROJECT_ID}.${DATASET}.recipient_executives\``,
  naicsSummary: `\`${PROJECT_ID}.${DATASET}.naics_summary\``,
  agencySummary: `\`${PROJECT_ID}.${DATASET}.agency_summary\``,
  // Pre-aggregated agency breakdowns (built monthly by
  // scripts/bq-build-agency-rollups.sql) so per-agency recipient/NAICS
  // queries read ~MB instead of scanning the full awards table. The big
  // BQ-quota saver.
  agencyTopRecipients: `\`${PROJECT_ID}.${DATASET}.agency_top_recipients\``,
  agencyTopNaics: `\`${PROJECT_ID}.${DATASET}.agency_top_naics\``,
  // Agency → contracting-office summary (Decision Makers office drill-down).
  // SAM POC data has no office; awards.awarding_office does — pre-aggregated
  // here (top 100 offices/agency by spend). Monthly build, ~MB reads.
  agencyOfficeSummary: `\`${PROJECT_ID}.${DATASET}.agency_office_summary\``,
  // Unified rollup for the /top/[slug] listicle pages (top contractors by
  // agency / naics / sub_agency / state / set_aside). Same monthly build.
  topContractorsByDimension: `\`${PROJECT_ID}.${DATASET}.top_contractors_by_dimension\``,
  // Canonical PROVEN PLAYERS (one row per 6-digit NAICS × UEI, HQ geography, NO rank cap). Maps
  // Players + MCP search_contractors read this when PLAYERS_SOURCE=canonical. Built by
  // scripts/players-rebuild.ts (src/lib/players/dataset.ts) — never read top_contractors_by_dimension
  // as a population; it is the national top 50 for the /top/* listicles only.
  playersNaicsRecipients: `\`${PROJECT_ID}.${DATASET}.players_naics_recipients\``,
  // Clustered lookups (built in build-derived.sql) that replace full-table
  // scans on /contracts/[piid] and /awards/[id]. awards is clustered on
  // (recipient_uei, recipient_name), so lookups by piid / award_id scanned
  // the whole 63M-row table — these clustered-by-key tables scan ~MB instead.
  piidLookup: `\`${PROJECT_ID}.${DATASET}.piid_lookup\``,
  awardDetailLookup: `\`${PROJECT_ID}.${DATASET}.award_detail_lookup\``,
  // Congressional district profile (tasks/district-profile/). award_district_facts holds the
  // districts and business-type facts per transaction; district_annual / district_top are the
  // clustered rollups the profile reads at request time (~MB per district).
  awardDistrictFacts: `\`${PROJECT_ID}.${DATASET}.award_district_facts\``,
  districtAnnual: `\`${PROJECT_ID}.${DATASET}.district_annual\``,
  districtTop: `\`${PROJECT_ID}.${DATASET}.district_top\``,
} as const;

export interface BqQueryParams {
  query: string;
  params?: Record<string, unknown>;
  /** BigQuery job labels. Prefer bqJobOptions() so all three dimensions exist. */
  labels?: Record<string, string>;
  // Maximum bytes the query is allowed to process. Hard ceiling
  // to prevent runaway costs from a bad WHERE clause.
  maximumBytesBilled?: string;
  /**
   * Opt a KNOWN-heavy job out of the runtime ceiling — the weekly ingest and the monthly
   * rollup rebuilds legitimately scan the whole table (measured: one full ingest ≈ 275 GB).
   * Must be passed EXPLICITLY and named, so a full-table scan is always a deliberate act by
   * a batch job rather than something a request path can do by accident.
   */
  bulkJob?: string;
}

/**
 * The runtime ceiling for an ordinary app query.
 *
 * MEASURED 2026-08-15 (dry runs are free, and work even while the daily quota is exhausted):
 *   contractor page, awards by UEI (clustered)  0.00 GiB
 *   naics/agency summary reads                  0.00 GiB
 *   related-contractors aggregate               4.48 GiB   ← the real heavy legitimate case
 *   SELECT * on awards                         41.06 GiB   ← the runaway shape
 *
 * Note the code comment here previously described the heavy case as "~3GB"; it is actually
 * 4.48 GiB, which is why the ceiling stays at 5 GiB rather than being tightened. Lowering it
 * to 2 GiB — my first instinct — would have broken a real feature to fix a problem it does
 * not cause.
 *
 * WHY THIS MATTERS BEYOND COST: the project carries a custom QueryUsagePerDay override
 * (mutable GCP configuration, far below the 200 TiB default — do not hardcode the live
 * ceiling here). When that daily quota is exhausted, EVERY query in the project fails
 * instantly at 0 bytes billed — including the awards-freshness oracle — so one runaway
 * scan does not just cost money, it BLINDS the guards for the rest of the day and
 * destroys the evidence of what ran away (all subsequent jobs log 0 bytes). This ceiling
 * makes that shape fail on its own, naming itself, instead of taking the project down
 * with it.
 */
const RUNTIME_MAX_BYTES = 5 * 1024 * 1024 * 1024;

/** What a deliberate bulk job may scan (one full ingest ≈ 275 GB across its statements). */
const BULK_MAX_BYTES = 200 * 1024 * 1024 * 1024;

export interface BqJobOptionInput {
  feature: string;
  tool: string;
  queryFamily: string;
  maximumBytesBilled?: string | number;
}

function labelPart(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 63);
  return normalized || fallback;
}

/** Build consistent, valid labels for cost attribution in JOBS_BY_PROJECT. */
export function bqJobOptions(input: BqJobOptionInput): Pick<
  BqQueryParams,
  'labels' | 'maximumBytesBilled'
> {
  return {
    labels: {
      feature: labelPart(input.feature, 'unknown'),
      tool: labelPart(input.tool, 'unknown'),
      query_family: labelPart(input.queryFamily, 'unknown'),
    },
    ...(input.maximumBytesBilled === undefined
      ? {}
      : { maximumBytesBilled: String(input.maximumBytesBilled) }),
  };
}

const DEFAULT_LABELS = bqJobOptions({
  feature: 'legacy',
  tool: 'unclassified',
  queryFamily: 'unclassified',
}).labels!;

/**
 * This exact predicate consumed 1.55 TiB in 416 calls on 2026-09-05. The
 * function-wrapped COALESCE prevents recipient_uei cluster pruning, so even
 * one family scans 3.807 GiB. Family expansion must read
 * recipients_rollup_merged.child_ueis instead.
 */
const UNSAFE_FAMILY_SCAN =
  /COALESCE\s*\(\s*(?:[a-z_][\w]*\.)?parent_uei\s*,\s*(?:[a-z_][\w]*\.)?recipient_uei\s*\)\s*=\s*@[a-z_][\w]*/i;

export function assertSafeBigQueryShape(query: string): void {
  if (UNSAFE_FAMILY_SCAN.test(query)) {
    throw new Error(
      'Unsafe corporate-family scan blocked: use recipients_rollup_merged.child_ueis, '
      + 'never COALESCE(parent_uei, recipient_uei) equality on awards',
    );
  }
}

/**
 * Estimate a query's cost WITHOUT running it.
 *
 * A BigQuery dry run is free: it consumes no slots, bills no bytes and counts
 * against no quota. It returns what the query WOULD scan.
 *
 * This exists because "measure before you spend" had no implementation. The
 * crawler-facing cold-scan path exhausted the daily quota and took the
 * authenticated Contractors panel down with it, and every guard added since
 * (RUNTIME_MAX_BYTES, the cacheOnly default, the SEO kill switch) caps the
 * damage AFTER a query is issued. This is the one that answers the question
 * beforehand, so a warmer can size its batches against a real number instead
 * of a guess.
 *
 * ALWAYS dry-run a new batch shape before executing it against production.
 */
export async function bqDryRun(opts: {
  query: string;
  params?: Record<string, unknown>;
}): Promise<{ bytesProcessed: number; gib: number }> {
  assertSafeBigQueryShape(opts.query);
  const client = getClient();
  const [job] = await client.createQueryJob({
    query: opts.query,
    params: opts.params,
    location: 'US',
    dryRun: true,
    labels: { ...DEFAULT_LABELS, dry_run: 'true' },
  });
  const bytes = Number(job.metadata?.statistics?.totalBytesProcessed ?? 0);
  return { bytesProcessed: bytes, gib: bytes / 1024 ** 3 };
}

export async function bqQuery<T = Record<string, unknown>>(opts: BqQueryParams): Promise<T[]> {
  assertSafeBigQueryShape(opts.query);
  const client = getClient();
  const [rows] = await client.query({
    query: opts.query,
    params: opts.params,
    location: 'US',
    labels: { ...DEFAULT_LABELS, ...opts.labels },
    // An explicit cap ALWAYS wins; otherwise a named bulk job gets the batch ceiling and
    // everything else gets the runtime ceiling. See RUNTIME_MAX_BYTES for the measurements.
    maximumBytesBilled: opts.maximumBytesBilled
      ?? String(opts.bulkJob ? BULK_MAX_BYTES : RUNTIME_MAX_BYTES),
  });
  return rows as T[];
}

/**
 * The guarded client, for callers that need BigQuery features bqQuery() does not expose
 * (sessions — see src/lib/players/bq-session.ts). Same build/test guard as every other call.
 */
export function getBigQueryClient(): BigQuery {
  return getClient();
}
