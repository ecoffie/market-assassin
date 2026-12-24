/**
 * ingest-usaspending-awards — keep the BigQuery `market-assasin.usaspending.awards` table FRESH.
 *
 * WHY THIS EXISTS (Eric, 2026-08-02): the 63M-row BQ awards table (which backs /awards, the
 * contractor DB, and — soon — the Past Awards map horizon) is a MANUAL bulk snapshot that was
 * last loaded 2026-04-23. The government is daily-fresh (FPDS reports award actions within ~3
 * business days; USASpending ingests nightly), so the table was ~110 days stale. Serving a "Past
 * Awards by NAICS" feature off April data in August would show a bidder an incomplete market —
 * exactly the silent-staleness class our oracles guard against. This script keeps it current.
 *
 * GRAIN (measured, not guessed): the table is TRANSACTION-level. `txn_id` is unique (141,880
 * rows = 141,880 distinct txn_id for Apr-2026); `award_id` repeats (one award = many mods). So
 * the incremental key is `txn_id`, and the load MERGEs on it (append-only would duplicate mods,
 * and re-issued corrections within FPDS's 90-day window would double-count).
 *
 * MECHANISM (mirrors scripts/load-nsn-bigquery.sh's `bq load`, adapted for incremental):
 *   1. watermark = MAX(action_date) currently in BQ.
 *   2. Request USASpending's async bulk-download API for CONTRACT award transactions with
 *      action_date in [watermark - TRAILING_CORRECTION_DAYS, today]. The trailing re-pull absorbs
 *      FPDS's 90-day corrections (amounts/dates that shift after the fact) — that window is
 *      RE-LOADED so a correction overwrites the stale row via the MERGE, not stacks on it.
 *   3. Poll the download job → fetch the zip → unzip the CSV(s).
 *   4. `bq load` the CSV into a STAGING table, then MERGE on txn_id into `awards`.
 *   5. Rebuild recipients, recipients_rollup, and recipients_rollup_merged from awards.
 *   6. Stamp the source max and successful-run wall clocks.
 *
 * BULK vs API: the async bulk-download returns ALL matching transactions in one zip (the API's
 * paginated spending_by_award caps at 100/page and is meant for interactive search, not a
 * ~180K-rows/month drain — the bulk-job rule: >1000 rows once → a local runner, never an HTTP
 * cron loop). This is that local runner.
 *
 * SAFETY: DRY-RUN BY DEFAULT. With no --apply it reports the plan (watermark, date range, the
 * download request it WOULD make, the MERGE it WOULD run) and writes NOTHING. --apply performs
 * the real download + load + merge. A multi-million-row BACKFILL (the one-time Apr→now catch-up)
 * is --apply --from=2026-04-23 and must be run deliberately after eyeballing the dry-run scope.
 *
 * USAGE:
 *   npx tsx scripts/ingest-usaspending-awards.ts                     # weekly incremental, DRY-RUN
 *   npx tsx scripts/ingest-usaspending-awards.ts --apply             # weekly incremental, REAL
 *   npx tsx scripts/ingest-usaspending-awards.ts --from=2026-04-23   # backfill the gap, DRY-RUN
 *   npx tsx scripts/ingest-usaspending-awards.ts --from=2026-04-23 --apply   # backfill, REAL
 *   npx tsx scripts/ingest-usaspending-awards.ts --idv-only --from=2024-10-01 --to=2025-09-30
 *       # historical IDV identity backfill for one FY, DRY-RUN (see tasks/idv-vehicle-foundation/)
 */

import { config } from 'dotenv';
config({ path: '.env.local' });
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bqQuery, BQ_TABLES } from '@/lib/bigquery/client';
import { runDistrictFactsMerge } from '@/lib/district-profile/facts-ingest';
import { runCompletenessGate } from '@/lib/awards-ingest/completeness-gate-run';
import { classifyIngestFailure, preflightBigQueryCredentials } from '@/lib/bigquery/credential-error';
import {
  buildPipelinePlan,
  buildAwardsMergeScript,
  buildMergeLocateSql,
  planMergeIdentity,
  type MergeLocateRow,
  formatJobBytes,
  mergeJobIds,
  parseChildJobIds,
  parseJobBytes,
  formatCompletenessGate,
  classifyMembers,
  DOD_AWARDING_AGENCY_CODE,
  IDV_IDENTITY_COLUMNS,
  LAGGARD_CONTINUITY_SLACK_DAYS,
  MAX_LAGGARD_EXTENSION_DAYS,
  COMPETITION_COLUMNS,
  AWARD_TERMS_COLUMNS,
  awardsColumnsQuery,
  resolveOptionalColumnGroups,
  type AwardsSchemaRead,
  resolveIngestWindowStart,
  planLaggardCatchUps,
  type LaggardCatchUp,
  buildLaggardWeeklyCountsSql,
  resolveDenseFrontier,
  encodeAwardsIngestClocks,
  encodeAdvancement,
  buildLaggardDebt,
  writeLaggardDebt,
  type LaggardDebtStore,
  MAX_LAGGARD_CATCHUP_DAYS,
  dodLagDays,
  type AwardsIngestAdvancement,
  formatStagingLoadFailure,
  loadCsvsIntoStaging,
  pipelineOutcome,
  validateCsvFile,
  BQ_AWARDS_ACQUISITION_POLL_MINUTES_ENV,
  maxPollIterations,
  parseAcquisitionPollMinutes,
  pollBulkDownloadUntilReady,
  downloadWithRetry,
  TransientHttpError,
  type AwardsIngestClocks,
} from '@/lib/awards-ingest';

// FPDS lets agencies correct records for ~90 days; re-pull that trailing window so a corrected
// transaction OVERWRITES its stale row (via the txn_id MERGE) instead of being missed.
const TRAILING_CORRECTION_DAYS = 100;
const USASPENDING_BULK = 'https://api.usaspending.gov/api/v2/bulk_download/awards/';
const STAGING_TABLE = 'awards_ingest_staging';
// The BQ project/dataset the awards table lives in (matches src/lib/bigquery/client.ts). Used to
// build the fully-qualified staging table name for the `bq load` CLI (bq needs plain fq, no backticks).
const PROJECT = 'market-assasin';
const DATASET = 'usaspending';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const fromArg = args.find((a) => a.startsWith('--from='))?.split('=')[1];
// --to=YYYY-MM-DD bounds a backfill (e.g. one fiscal year per run); default today.
const toArg = args.find((a) => a.startsWith('--to='))?.split('=')[1];
// --idv-only: request IDV award types only. For the one-time historical IDV identity backfill
// (tasks/idv-vehicle-foundation/README.md step 4) — requires an explicit --from.
const IDV_ONLY = args.includes('--idv-only');
const CONTRACT_AWARD_TYPES = ['A', 'B', 'C', 'D'];
const IDV_AWARD_TYPES = ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E'];

function log(...m: unknown[]) { console.log('[ingest-awards]', ...m); }
function isoDay(d: Date) { return d.toISOString().slice(0, 10); }

async function currentWatermark(): Promise<string> {
  const rows = await bqQuery<{ max_date?: string }>({
    query: `SELECT CAST(MAX(action_date) AS STRING) AS max_date FROM ${BQ_TABLES.awards} WHERE fiscal_year >= 2025`,
  });
  const max = rows?.[0]?.max_date;
  if (!max) throw new Error('could not read MAX(action_date) from awards — refusing to guess a start date');
  return max;
}

/**
 * Global MAX(action_date) AND DoD's dense frontier. DoD publishes on a ~90-day delay, so the
 * global max (civilian-driven) cannot tell us where DoD's data stops — see ingest-window.ts.
 * A failed frontier read is UNMEASURED (null → the window falls back to the legacy global rule),
 * never a reason to fail the weekly ingest.
 */
async function currentWatermarks(): Promise<{ global: string; dod: string | null }> {
  const max = await currentWatermark();
  const asOf = isoDay(new Date());
  try {
    const weeks = await bqQuery<{ week: string; n: number }>({
      query: buildLaggardWeeklyCountsSql(BQ_TABLES.awards, asOf, DOD_AWARDING_AGENCY_CODE),
    });
    return { global: max, dod: resolveDenseFrontier(weeks.map((w) => ({ week: String(w.week), n: Number(w.n) })), asOf) };
  } catch (error) {
    log(`WARNING: DoD dense-frontier read failed (${error instanceof Error ? error.message : String(error)}) — using the global watermark only`);
    return { global: max, dod: null };
  }
}

/**
 * Which optional column groups does the live `awards` schema carry — the 7 IDV identity columns
 * and the 9 competition columns (tasks/competition-fields/)? One read of names AND types; the
 * decision is src/lib/awards-ingest/schema-read.ts. A failed or empty read now FAILS CLOSED
 * (1c, 2026-12-13): the old fallback to the legacy 41-column MERGE left the IDV columns NULL on every
 * merged row when a read-only key could not see INFORMATION_SCHEMA. A partial DDL or a type mismatch
 * still refuses; a readable schema that lacks a group still uses the narrower MERGE.
 */
async function optionalColumnGroupsPresent(): Promise<{ idv: boolean; competition: boolean; awardTerms: boolean }> {
  let read: AwardsSchemaRead;
  try {
    const rows = await bqQuery<{ column_name: string; data_type: string }>({
      query: awardsColumnsQuery(PROJECT, DATASET),
    });
    read = { ok: true, columns: (rows ?? []).map((r) => ({ name: r.column_name, dataType: r.data_type })) };
  } catch (error) {
    read = { ok: false, error };
  }
  return resolveOptionalColumnGroups(read);
}

let preflightPassed = false;

async function main() {
  log(APPLY ? 'MODE: APPLY (real load)' : 'MODE: DRY-RUN (no writes) — pass --apply to load for real');

  // LOGIN PREFLIGHT (1c, 2026-12-13): a rotated or revoked key used to surface as a bare `invalid_grant`
  // halfway into the run. Prove both logins first: the app client (GCP_SA_JSON) always, and the `bq` CLI
  // (gcloud login; the apply path's load + MERGE) on --apply. A dead login exits 2 with one clear message.
  await preflightBigQueryCredentials({
    probeSdk: () => bqQuery({ query: 'SELECT 1 AS ok' }),
    probeCli: APPLY
      ? () => { execFileSync('bq', ['--project_id=' + PROJECT, 'query', '--nouse_legacy_sql', '--dry_run', 'SELECT 1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
      : undefined,
  });
  preflightPassed = true;
  log(`BigQuery login OK (GCP_SA_JSON${APPLY ? ' + bq CLI' : ''})`);

  const watermarks = await currentWatermarks();
  const watermark = watermarks.global;
  const today = isoDay(new Date());
  if (IDV_ONLY && !fromArg) throw new Error('--idv-only is a backfill mode and requires an explicit --from=YYYY-MM-DD');
  if (toArg && !fromArg) throw new Error('--to= requires an explicit --from=');
  const endDate = toArg || today;

  // Start date = an explicit --from (backfill) OR the earlier of (global watermark − correction
  // window) and (DoD's own watermark − continuity slack). See src/lib/awards-ingest/ingest-window.ts.
  let startDate: string;
  let windowAnchor = 'explicit --from';
  // Capped laggards are pulled ALONE for [frontier − slack, window start) — see planLaggardCatchUps.
  let catchUps: LaggardCatchUp[] = [];
  let uncoveredLaggards: Array<{ cohort: string; reason: string }> = [];
  if (fromArg) {
    startDate = fromArg;
  } else {
    const window = resolveIngestWindowStart({
      globalMax: watermark,
      laggardMaxes: { [DOD_AWARDING_AGENCY_CODE]: watermarks.dod },
      correctionDays: TRAILING_CORRECTION_DAYS,
      laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS,
    });
    startDate = window.startDate;
    windowAnchor = window.anchor;
    if (window.cappedLaggards.length > 0) {
      const plan = planLaggardCatchUps({
        window,
        laggardMaxes: { [DOD_AWARDING_AGENCY_CODE]: watermarks.dod },
        laggardSlackDays: LAGGARD_CONTINUITY_SLACK_DAYS,
      });
      catchUps = plan.catchUps;
      uncoveredLaggards = plan.uncovered;
      log(`laggard cohort(s) ${window.cappedLaggards.join(', ')} end more than ${MAX_LAGGARD_EXTENSION_DAYS} days before the weekly window — catching up with a cohort-only pull`);
      for (const c of catchUps) log(`  catch-up ${c.cohort} (${c.agency.name}): action_date ${c.startDate} → ${c.endDate} (${c.days} days)`);
      for (const u of uncoveredLaggards) log(`ERROR: laggard ${u.cohort} NOT caught up: ${u.reason} — this run will end NON-GREEN before the clock stamp`);
    }
    if (window.unmeasuredLaggards.length > 0) {
      log(`WARNING: laggard cohort(s) ${window.unmeasuredLaggards.join(', ')} have no measurable dense frontier — window anchored on the global watermark only`);
    }
  }
  const hasUncoveredLaggards = uncoveredLaggards.length > 0;
  const optionalGroups = await optionalColumnGroupsPresent();
  const writeIdvIdentity = optionalGroups.idv;
  const writeCompetition = optionalGroups.competition;
  const writeAwardTerms = optionalGroups.awardTerms;

  log(`BQ awards watermark (current MAX action_date): ${watermark}`);
  log(`DoD (${DOD_AWARDING_AGENCY_CODE}) dense frontier: ${watermarks.dod ?? 'UNMEASURED'} · window anchor: ${windowAnchor}`);
  log(`IDV identity columns (${IDV_IDENTITY_COLUMNS.map((c) => c.target).join(', ')}): ` +
    (writeIdvIdentity ? 'present in awards — MERGE will write them' : 'absent from awards — MERGE keeps the legacy 41 columns'));
  log(`competition columns (${COMPETITION_COLUMNS.map((c) => c.target).join(', ')}): ` +
    (writeCompetition ? 'present in awards — MERGE will write them' : 'absent from awards — MERGE leaves them out'));
  log(`award-terms columns (${AWARD_TERMS_COLUMNS.map((c) => c.target).join(', ')}): ` +
    (writeAwardTerms ? 'present in awards — MERGE will write them' : 'absent from awards — MERGE leaves them out'));
  log(`today: ${today}`);
  log(`staleness: ${Math.round((Date.parse(today) - Date.parse(watermark)) / 86400000)} days behind`);
  log(`award types: ${IDV_ONLY ? 'IDV only (--idv-only)' : 'contracts + IDVs'}`);
  log(`planned pull window: action_date ${startDate} → ${endDate}` +
    (fromArg ? ' (BACKFILL — explicit --from)' : ` (weekly incremental: min(watermark − ${TRAILING_CORRECTION_DAYS}d, DoD dense frontier − ${LAGGARD_CONTINUITY_SLACK_DAYS}d))`));

  // Request contract + IDV award TYPES (rows land in Contracts*.csv). A separate IDV-named ZIP
  // member is classified and fails closed before MERGE — we do not invent an IDV file mapping.
  const downloadRequest = {
    filters: {
      prime_award_types: IDV_ONLY ? IDV_AWARD_TYPES : [...CONTRACT_AWARD_TYPES, ...IDV_AWARD_TYPES],
      date_type: 'action_date',
      date_range: { start_date: startDate, end_date: endDate },
    },
    columns: [], // empty = USASpending's full standard award column set
    file_format: 'csv',
  };

  const catchUpRequests = catchUps.map((c) => ({
    label: `catch-up ${c.cohort}`,
    body: {
      filters: {
        prime_award_types: [...CONTRACT_AWARD_TYPES, ...IDV_AWARD_TYPES],
        agencies: [c.agency],
        date_type: 'action_date',
        date_range: { start_date: c.startDate, end_date: c.endDate },
      },
      columns: [],
      file_format: 'csv',
    },
  }));
  const requests = [{ label: 'main window', body: downloadRequest }, ...catchUpRequests];

  log(`bulk-download request(s) that WOULD be POSTed to USASpending (${requests.length}):`);
  log('  ' + USASPENDING_BULK);
  for (const r of requests) log(`  [${r.label}] ` + JSON.stringify(r.body));
  log(`staging table: ${BQ_TABLES.awards.replace('awards`', STAGING_TABLE + '`')}`);
  log(`MERGE key: txn_id (transaction grain — measured unique)`);

  if (!APPLY) {
    log('DRY-RUN complete. No download requested, no BQ writes.');
    log('Next: eyeball the window above, then re-run with --apply (weekly) or --from=<date> --apply (backfill).');
    return;
  }

  // ── APPLY path — real download → bq load staging → MERGE on txn_id ──────────────────────────
  // 1–3. For each request (the main window, then any laggard catch-up): POST → poll → fetch zip →
  //      classify + validate every member. Any failure aborts before staging (nothing written).
  const pollMinutes = parseAcquisitionPollMinutes(process.env[BQ_AWARDS_ACQUISITION_POLL_MINUTES_ENV]);
  const work = mkdtempSync(join(tmpdir(), 'awards-ingest-'));
  try {
    const acquire = async (label: string, body: unknown, dir: string): Promise<{ csvs: string[]; rows: number }> => {
      log(`[${label}] requesting USASpending bulk-download…`);
      const dlResp = await fetch(USASPENDING_BULK, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!dlResp.ok) throw new Error(`[${label}] bulk-download request failed: ${dlResp.status} ${await dlResp.text()}`);
      const dl = await dlResp.json() as { status_url: string; file_url: string; file_name: string };
      log(`[${label}] job queued: ${dl.file_name}`);
      // USASpending generates the zip server-side; a 100-day correction window can exceed 20 minutes (measured ~51 min).
      const pollResult = await pollBulkDownloadUntilReady({
        statusUrl: dl.status_url,
        initialFileUrl: dl.file_url,
        maxIterations: maxPollIterations(pollMinutes),
        pollMinutesForTimeoutMessage: pollMinutes,
        fetchStatus: async (statusUrl) => {
          const resp = await fetch(statusUrl);
          // 429 / 5xx are retried by the poller (a dropped connection too); any other non-2xx fails at once.
          if (resp.status === 429 || resp.status >= 500) throw new TransientHttpError(resp.status, `[${label}] bulk-download status`);
          if (!resp.ok) {
            throw new Error(`[${label}] bulk-download status failed: ${resp.status}`);
          }
          return resp.json() as Promise<{ status: string; total_rows?: number; file_url?: string; message?: string }>;
        },
        log: (message) => log(`[${label}] ${message}`),
      });
      log(`[${label}] download ready: ${pollResult.totalRows} transactions`);
      // Classify the complete archive before staging so an unsupported sibling cannot disappear
      // behind a contracts-only filename filter.
      mkdirSync(dir, { recursive: true });
      const zipPath = join(dir, 'awards.zip');
      const buf = await downloadWithRetry(pollResult.fileUrl, { log: (message) => log(`[${label}] ${message}`) });
      writeFileSync(zipPath, buf);
      const memberPaths = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
        .split(/\r?\n/)
        .filter(Boolean);
      const members = classifyMembers(memberPaths);
      execFileSync('unzip', ['-o', '-q', zipPath, '-d', dir]);
      const contractPaths = members
        .filter((member) => member.kind === 'contracts')
        .map((member) => member.path);
      const csvValidations = await Promise.all(contractPaths.map(async (path) => ({
        path,
        ...await validateCsvFile(join(dir, path)),
      })));
      const plan = buildPipelinePlan({ members, csvValidations });
      if (plan.status !== 'ready') {
        throw new Error(`[${label}] ${plan.status}: ${plan.reason}`);
      }
      return { csvs: plan.loadablePaths.map((path) => join(dir, path)), rows: Number(pollResult.totalRows) || 0 };
    };

    const csvs: string[] = [];
    let totalRows = 0;
    for (const [i, r] of requests.entries()) {
      const got = await acquire(r.label, r.body, join(work, `req-${i}`));
      csvs.push(...got.csvs);
      totalRows += got.rows;
    }
    const acquiredAt = new Date().toISOString();
    log(`unzipped ${csvs.length} CSV file(s) from ${requests.length} download(s)`);

    // 4. bq load with a deterministic all-STRING schema (mirrors load-to-bq.sh raw landing).
    //    Typed casts happen only in the MERGE below. First CSV --replace's staging; siblings
    //    --noreplace append. Any load failure aborts before MERGE / rebuild / clock stamp.
    const schemaPath = join(work, 'staging-schema.json');
    try {
      loadCsvsIntoStaging({
        projectId: PROJECT,
        dataset: DATASET,
        stagingTable: STAGING_TABLE,
        csvPaths: csvs,
        schemaFilePath: schemaPath,
        execLoad: (args) => {
          execFileSync('bq', args, { stdio: 'inherit' });
        },
        log: (message) => log(message),
      });
    } catch (error) {
      const message = formatStagingLoadFailure(error);
      log(message);
      throw new Error(message, { cause: error });
    }

    const stagingFq = `${PROJECT}.${DATASET}.${STAGING_TABLE}`;

    // 5. MERGE staging → awards on txn_id (the measured-unique transaction key). Update-on-match
    //    (absorbs FPDS 90-day corrections in the trailing window), insert-on-miss (new txns). The
    //    SELECT is the explicit CSV→target mapping (USASpending long names → the MERGE columns derived from awards-schema.ts; the
    //    exec_* / detail cols the bulk export omits stay NULL, same as existing rows).
    // IDENTITY = txn_id, wherever the row lives (A1, 2026-10-04: a date-bounded ON clause inserted a
    // second copy of every transaction USASpending re-dated into the window). The table is
    // partitioned RANGE_BUCKET(fiscal_year), so a date bound never pruned anything (both forms
    // dry-run 42.97 GiB). Instead: LOCATE which fiscal_year partitions hold the staged keys
    // (one read of txn_id+fiscal_year, ~3.1 GiB), then MERGE on txn_id restricted to exactly those
    // partitions (literal FYs → pruned: ~3.9 GiB per FY), inside a transaction whose ASSERT rolls the
    // MERGE back if any staged key ends with more rows than it started with. We run it via the
    // `bq query` CLI (like the load) — the app's bqQuery helper is cost-capped for READ safety.
    log('locating staged transaction keys in awards (txn_id → fiscal_year partitions)…');
    // Our own job ids, so the measured bytes (locate / MERGE / ASSERT) can be read back and compared
    // with the dry-run estimates. Reporting never fails the run.
    const jobIds = mergeJobIds(new Date(), process.env.GITHUB_RUN_ID || Math.random().toString(36).slice(2, 10));
    const reportBytes = (scriptRan: boolean) => {
      const show = (id: string) => parseJobBytes(execFileSync('bq',
        ['--project_id=' + PROJECT, '--location=US', 'show', '--format=json', '-j', id],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      try { log(formatJobBytes('locate', show(jobIds.locate))); } catch (e) { log(`[bytes] locate unmeasured: ${e instanceof Error ? e.message.split('\n')[0] : e}`); }
      if (!scriptRan) return;
      try {
        log(formatJobBytes('merge-script', show(jobIds.script)));
        const children = parseChildJobIds(execFileSync('bq',
          ['--project_id=' + PROJECT, '--location=US', 'ls', '-j', `--parent_job_id=${jobIds.script}`, '-n', '20', '--format=json'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
        for (const id of children.reverse()) log(formatJobBytes('  statement', show(id)));
      } catch (e) { log(`[bytes] merge-script unmeasured: ${e instanceof Error ? e.message.split('\n')[0] : e}`); }
    };
    let mergePlan;
    try {
      const out = execFileSync('bq', ['--project_id=' + PROJECT, `--job_id=${jobIds.locate}`, 'query', '--nouse_legacy_sql', '--format=json'],
        { input: buildMergeLocateSql({ awardsTable: BQ_TABLES.awards, stagingFq }), encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
      const rows = JSON.parse(out) as MergeLocateRow[];
      if (rows.length !== 1) throw new Error(`locate returned ${rows.length} rows, expected 1`);
      mergePlan = planMergeIdentity(rows[0]);
    } catch (error) {
      reportBytes(false);
      const outcome = pipelineOutcome({ lastCompleted: 'staging_load', failedAt: 'merge' });
      throw new Error(`${outcome.status}: MERGE refused at the identity locate step`, { cause: error });
    }
    log(`MERGE identity: ${mergePlan.identity.kind === 'located'
      ? `txn_id within fiscal_year [${mergePlan.identity.fiscalYears.join(', ')}]`
      : 'txn_id, unbounded (an existing match has a NULL fiscal_year)'}`
      + ` · staged keys ${mergePlan.stagedKeys} · already present ${mergePlan.locatedKeys} (${mergePlan.locatedRows} rows)`
      + ` · rows after MUST equal ${mergePlan.expectedRowsAfter}`);
    if (mergePlan.locatedRows > mergePlan.locatedKeys) {
      // Not a refusal: the MERGE updates every copy and adds none (the ASSERT holds the count), but an
      // existing duplicate keeps double-counting obligations until the reviewed cleanup removes it.
      log(`WARNING: ${mergePlan.locatedRows - mergePlan.locatedKeys} pre-existing duplicate awards row(s) share a staged txn_id`
        + ' (tasks/awards-warehouse-duplicate-txn-2026-11-28.md) — this MERGE neither adds nor removes them');
    }
    log('MERGE staging → awards on txn_id (transactional, identity-asserted)…');
    const mergeSql = buildAwardsMergeScript({
      awardsTable: BQ_TABLES.awards,
      stagingFq,
      plan: mergePlan,
      idvIdentityColumns: writeIdvIdentity,
      competitionColumns: writeCompetition,
      awardTermsColumns: writeAwardTerms,
    });
    try {
      execFileSync('bq', ['--project_id=' + PROJECT, `--job_id=${jobIds.script}`, 'query', '--nouse_legacy_sql'],
        { input: mergeSql, stdio: ['pipe', 'inherit', 'inherit'] });
    } catch (error) {
      // An ASSERT failure lands here: BigQuery rolled the MERGE back. That is the guard working —
      // never retry around it or bypass it.
      reportBytes(true);
      const outcome = pipelineOutcome({ lastCompleted: 'staging_load', failedAt: 'merge' });
      throw new Error(`${outcome.status}: MERGE failed or its identity ASSERT rolled it back (nothing merged)`, { cause: error });
    }
    reportBytes(true);
    const mergedAt = new Date().toISOString();

    const after = await currentWatermark();
    log(`MERGE complete. Awards source max is now ${after} (was ${watermark}). Loaded ~${totalRows} transactions.`);

    // DISTRICT FACTS (tasks/district-profile): the same staged rows → award_district_facts on txn_id.
    // A no-op until that table exists; a failure is logged and never undoes or fails the awards MERGE.
    const factsJobId = `${jobIds.script}_district_facts`;
    const facts = runDistrictFactsMerge({
      run: (bqArgs, stdin) => execFileSync('bq', bqArgs, { input: stdin, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }),
      log,
      project: PROJECT,
      dataset: DATASET,
      stagingTable: STAGING_TABLE,
      jobId: factsJobId,
    });
    if (facts.status !== 'skipped_table_absent') {
      // Billed bytes of the facts MERGE, read back like the awards MERGE's. Reporting never fails the run.
      try {
        log(formatJobBytes('district-facts', parseJobBytes(execFileSync('bq',
          ['--project_id=' + PROJECT, '--location=US', 'show', '--format=json', '-j', factsJobId],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))));
      } catch (e) { log(`[bytes] district-facts unmeasured: ${e instanceof Error ? e.message.split('\n')[0] : e}`); }
    }

    // ADVANCEMENT RECORD (2026-11-29, src/lib/awards-ingest/advancement.ts): what this run actually changed, written
    // BEFORE the gates below so a run that later fails still records it. check-data-freshness alerts on zero
    // advancement / a DoD lag over the cap. Weekly incremental runs only (a --from/--to backfill is not the weekly
    // signal). A failed write is logged loudly and never undoes the MERGE; once this run stamps its clocks, the watchdog
    // reports the missing record (missing_record), so the failure is never silent.
    if (!fromArg && !IDV_ONLY) {
      try {
        const frontierAfter = (await currentWatermarks()).dod;
        const advancement: AwardsIngestAdvancement = {
          runAt: mergedAt,
          window: { from: startDate, to: endDate },
          rowsInserted: mergePlan.expectedRowsAfter - mergePlan.locatedRows,
          rowsUpdated: mergePlan.locatedRows,
          maxActionDateBefore: watermark,
          maxActionDateAfter: after,
          dodFrontier: frontierAfter,
          dodLagDays: dodLagDays(today, frontierAfter),
          catchUps: catchUps.map((c) => ({ cohort: c.cohort, from: c.startDate, to: c.endDate })),
        };
        log(`advancement: inserted ${advancement.rowsInserted} · updated ${advancement.rowsUpdated} · max ${watermark} → ${after} · DoD frontier ${frontierAfter ?? 'UNMEASURED'} (${advancement.dodLagDays ?? '?'} days)`);
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!url || !key) throw new Error('Supabase env missing');
        const { createClient } = await import('@supabase/supabase-js');
        const sbAdv = createClient(url, key);
        const ADV_TABLE = 'data_sources'; // a constant: the wiring tests anchor on the clock stamp's literal .from() call below
        const { data: row, error: readErr } = await sbAdv.from(ADV_TABLE).select('notes').eq('key', 'bq_awards').limit(1).maybeSingle();
        if (readErr || !row) throw new Error(readErr?.message || 'data_sources[bq_awards] missing');
        const { data: upd, error: updErr } = await sbAdv.from(ADV_TABLE)
          .update({ notes: encodeAdvancement(row.notes, advancement) }).eq('key', 'bq_awards').select('key').limit(1).maybeSingle();
        if (updErr || !upd) throw new Error(updErr?.message || 'advancement update touched no row');
      } catch (e) {
        log(`ERROR: advancement record NOT written (${e instanceof Error ? e.message : e}) — if this run stamps its clocks, the watchdog reports missing_record`);
      }
    }

    // LAGGARD DEBT (#3142): an uncovered cohort is a known hole. The run ends NON-GREEN at the capped-laggard gate below
    // (before any clock stamp); this is the lasting trace, written HERE so a later gate failure cannot skip it. It goes on
    // the existing data_sources[bq_awards] notes (versioned block, src/lib/awards-ingest/laggard-debt.ts), which the admin
    // inventory reads. A failed write is logged loudly and never replaces the throw.
    if (hasUncoveredLaggards) {
      try {
        const debt = buildLaggardDebt({
          uncovered: uncoveredLaggards,
          laggardMaxes: { [DOD_AWARDING_AGENCY_CODE]: watermarks.dod },
          windowStart: startDate,
          slackDays: LAGGARD_CONTINUITY_SLACK_DAYS,
          maxCatchUpDays: MAX_LAGGARD_CATCHUP_DAYS,
          runAt: new Date().toISOString(),
        });
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!url || !key) throw new Error('Supabase env missing');
        const { createClient } = await import('@supabase/supabase-js');
        await writeLaggardDebt(createClient(url, key) as unknown as LaggardDebtStore, debt); // structural slice of the client; the full generic type is too deep for tsc
        log(`laggard debt recorded on data_sources[bq_awards]: cohort ${debt.cohorts[0].cohort} frontier ${debt.cohorts[0].frontier ?? 'UNMEASURED'} (${debt.cohorts[0].daysUncovered ?? '?'} days uncovered)`);
      } catch (e) {
        log(`ERROR: laggard debt record NOT written (${e instanceof Error ? e.message : e}) — the run still ends non-green at the capped-laggard gate`);
      }
    }

    // IDV-only history backfill: run once per fiscal year, so the (heavy, ~full-table) recipients
    // rebuild is deferred to the next weekly run instead of repeating it per FY. Any IDV txn this
    // INSERTs shows in recipient rollups from that rebuild on. Clocks are not stamped.
    if (IDV_ONLY) {
      log('--idv-only: recipients rebuild and clock stamp skipped (next weekly run rebuilds)');
      return;
    }

    const rebuildSql = readFileSync(
      resolve(process.cwd(), 'scripts/usaspending-ingest/rebuild-recipients-from-awards.sql'),
      'utf8',
    );
    log('rebuilding recipients, recipients_rollup, and recipients_rollup_merged...');
    try {
      execFileSync('bq', ['--project_id=' + PROJECT, 'query', '--nouse_legacy_sql'],
        { input: rebuildSql, stdio: ['pipe', 'inherit', 'inherit'] });
    } catch (error) {
      const outcome = pipelineOutcome({ lastCompleted: 'merge', failedAt: 'rebuild_recipients' });
      throw new Error(`${outcome.status}: MERGE succeeded but recipients rebuild failed`, { cause: error });
    }
    const recipientsRebuiltAt = new Date().toISOString();

    // A partial backfill (IDV types only, or a window that stops before today) is NOT a weekly
    // refresh: stamping the run clocks would tell the freshness oracle a full refresh happened.
    if (IDV_ONLY || toArg) {
      log('partial backfill (--idv-only / --to): data_sources[bq_awards] clocks deliberately NOT stamped');
      return;
    }

    // COMPLETENESS HARD GATE (2026-10-04, A1 incident): a fresh MAX(action_date) cannot prove
    // historical completeness. Before anything is published as current, every SETTLED cohort-month
    // is checked against USASpending. A WAREHOUSE_HOLE, an unmeasurable source, or a malformed agency
    // code in this run's staged rows fails the run HERE — the clocks below are never stamped, the
    // workflow goes red, and nothing is repaired automatically.
    const gate = await runCompletenessGate({ awardsTable: BQ_TABLES.awards, stagingFq, log });
    for (const line of formatCompletenessGate(gate)) log(line);
    if (gate.verdict === 'fail') {
      const outcome = pipelineOutcome({ lastCompleted: 'rebuild_recipients', failedAt: 'stamp_clocks' });
      throw new Error(`${outcome.status}: awards completeness gate FAILED — not published as healthy/current: ${gate.failures.join(' | ')}`);
    }

    // CAPPED-LAGGARD GATE (2026-11-29): a laggard cohort that this run could not catch up is a known
    // hole growing behind the window. The MERGE above is kept (it is correct for what it loaded), but
    // the run ends NON-GREEN here and the clocks are not stamped — never silently current.
    if (uncoveredLaggards.length > 0) {
      const outcome = pipelineOutcome({ lastCompleted: 'rebuild_recipients', failedAt: 'stamp_clocks' });
      throw new Error(`${outcome.status}: laggard cohort(s) not caught up — ${uncoveredLaggards.map((u) => `${u.cohort}: ${u.reason}`).join(' | ')}`);
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('failed_clock_stamp: Supabase env missing');
    const { createClient } = await import('@supabase/supabase-js');
    const sb = createClient(url, key);
    const { data: sourceRow, error: readError } = await sb
      .from('data_sources')
      .select('notes')
      .eq('key', 'bq_awards')
      .limit(1)
      .maybeSingle();
    if (readError || !sourceRow) {
      throw new Error(`failed_clock_stamp: ${readError?.message || 'data_sources[bq_awards] missing'}`);
    }
    const clocks: AwardsIngestClocks = {
      sourceActionMax: after,
      acquiredAt,
      mergedAt,
      recipientsRebuiltAt,
    };
    const lastBuilt = recipientsRebuiltAt.slice(0, 10);
    const { data: stamped, error: stampError } = await sb
      .from('data_sources')
      .update({
        last_built: lastBuilt,
        notes: encodeAwardsIngestClocks(sourceRow.notes, clocks),
      })
      .eq('key', 'bq_awards')
      .select('key')
      .limit(1)
      .maybeSingle();
    if (stampError || !stamped) {
      throw new Error(`failed_clock_stamp: ${stampError?.message || 'stamp updated no row'}`);
    }
    log(`data_sources[bq_awards] stamped successful full refresh at ${lastBuilt}`);

    // Proven Players chain (src/lib/players). OFF until the awards incident is repaired and
    // reconciled — set PLAYERS_REBUILD_AFTER_INGEST=on then. Even when on, runPlayersRebuild refuses
    // while awards cohort completeness is not `complete`, and records the refusal. A Players failure
    // never fails the awards ingest (the awards clocks above are already stamped).
    if ((process.env.PLAYERS_REBUILD_AFTER_INGEST || '').trim() === 'on') {
      try {
        const { runPlayersRebuild } = await import('../src/lib/players/rebuild-run');
        const rec = await runPlayersRebuild({ go: true, log: (m) => log(`players: ${m}`) });
        log(`players rebuild: ${rec.status} — ${rec.detail}`);
      } catch (e) {
        log(`players rebuild errored (awards ingest unaffected): ${(e as Error).message}`);
      }
    } else {
      log('players rebuild skipped (PLAYERS_REBUILD_AFTER_INGEST is not "on")');
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  // A dead credential gets the one operator message and exit code 2. Only a PREFLIGHT failure may say
  // nothing was read or written; after it, the run may have written, and any other error (a USASpending
  // SyntaxError included) stays an ordinary exit 1.
  const { exitCode, message } = classifyIngestFailure(e, preflightPassed);
  console.error(`[ingest-awards] FAILED: ${message}`);
  process.exit(exitCode);
});
