/**
 * Live-sync data-age checks for /api/cron/check-data-freshness (daily 13:05 UTC, ops Slack).
 *
 * Each check reads ONE table's own clock (the newest row's timestamp) and flags it when older than the threshold.
 * Data-age alarm (Agent 4 / Eric, 2026-11-25): Ask Mindy cites these datasets with an "as of" chip; Eric saw
 * "Lookup sam entity · as of 2026-08-25" in a live answer and nothing had alerted.
 *
 * Unknown is never fresh: a read error is `unreadable`, an empty table or missing timestamp is `no_timestamp`; both
 * alert. Thresholds are the producer's cadence plus grace, justified per check.
 */
export interface LiveSyncCheck {
  key: string;
  name: string;
  table: string;
  column: string;
  staleDays: number;
  /**
   * Optional tighter threshold in HOURS for feeds that write many times a day. When set it replaces staleDays for the
   * verdict (raw age, no day rounding). sam_opportunities went 2.5 days without a new notice on 2026-11-25..27 (two
   * expired keys) and a 2-day threshold only fired on day 3 (Agent 4 review of #2490).
   */
  staleHours?: number;
  refreshWith: string;
  /**
   * Optional equality filter so the clock reads ONE producer's rows (fixed in code, never user input). Without it a
   * different writer's fresh rows can mask a stale bulk load: sam_entities gets a handful of live-path rows daily
   * while ~900K bulk rows sit at the August extract (Agent 4 review, 2026-11-25).
   */
  where?: { column: string; equals: string };
  /**
   * Lower bound on `column`, in days, applied to the clock read (`column >= now - N days`).
   * For sam_entities_sweep this stops the synced_at index scan (idx_sam_entities_synced_at filters source
   * after the scan). No row inside the bound is an empty clock, which classifies as not fresh.
   */
  notBeforeDays?: number;
  /** Set on a coverage check so callers label it coverage, not a freshness clock. */
  label?: 'coverage';
  /**
   * A producer deliberately switched off (ops alert audit 2026-11-29, noise #1). Its staleness is EXPECTED: it is
   * still measured and reported in the JSON (`parked`), but never alerts and never fails the run. Remove the field when
   * the producer is re-enabled.
   */
  parked?: { since: string; reason: string };
  /**
   * Coverage verdict for a table refreshed by more than one writer (2026-11-29). The newest timestamp alone cannot judge
   * it: a few live rows make any table look fresh, and filtering to one writer ignores the others. With `coverage`, the
   * check is fresh only when at least `minFraction` of ALL rows have the column within the threshold window.
   */
  coverage?: { minFraction: number };
}

/** Verdict for a coverage check: share of rows inside the window vs the minimum. Unknown counts are never fresh. */
export function classifyCoverage(
  check: LiveSyncCheck,
  counts: { total: number | null; recent: number | null; error?: string | null },
): { status: 'fresh' | 'stale' | 'unreadable'; fraction: number | null; detail: string } {
  if (counts.error || counts.total == null || counts.recent == null) {
    return { status: 'unreadable', fraction: null, detail: `coverage counts unreadable${counts.error ? `: ${counts.error}` : ''}` };
  }
  if (counts.total === 0) return { status: 'stale', fraction: null, detail: 'table empty' };
  const fraction = counts.recent / counts.total;
  const min = check.coverage?.minFraction ?? 1;
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  const detail = `${counts.recent.toLocaleString('en-US')} of ${counts.total.toLocaleString('en-US')} rows (${pct(fraction)}) refreshed in the last ${check.staleDays}d; minimum ${pct(min)}`;
  return { status: fraction >= min ? 'fresh' : 'stale', fraction, detail };
}

export const LIVE_SYNC_CHECKS: readonly LiveSyncCheck[] = [
  {
    // extracted_at is written on EVERY upsert (R4), so its max is "when the extractor last re-read
    // the corpus" — it used to be first-insert only and could not serve as this clock.
    key: 'sam_events_reread',
    name: 'Federal events (SAM notice re-read, daily 07:00 UTC)',
    table: 'sam_events',
    column: 'extracted_at',
    staleDays: 2,
    refreshWith: 'live sync — verify /api/cron/extract-sam-events is running (cron_job_runs.http_status)',
  },
  {
    key: 'federal_contacts_sync',
    name: 'Government contacts (SAM POC daily sync)',
    table: 'federal_contacts',
    column: 'updated_at',
    staleDays: 3, // daily sync; 3d of silence = pipeline likely broken
    refreshWith: 'live sync — verify /api/cron/sync-gov-buyer-data is running',
  },
  {
    // Honesty only (specialty repair stays PARKED): max(synced_at) is last REAL data, not last
    // cron attempt. sync-dibbs disabled 2026-11-02; control plane still said current.
    key: 'dibbs_rfqs_data',
    name: 'DLA DIBBS RFQs (last real data via synced_at)',
    table: 'dibbs_rfqs',
    column: 'synced_at',
    staleDays: 3,
    refreshWith: 'sync-dibbs is DISABLED (Apify cost) — do not re-enable without Eric; mark control plane content_stale',
    parked: { since: '2026-11-02', reason: 'sync-dibbs disabled (Apify cost); specialty feeds parked — re-enable only with Eric' },
  },
  {
    // Empty table / no synced_at → alert. Stops silent false green.
    key: 'dod_sbir_topics_data',
    name: 'DoD SBIR topics cache (dod_sbir_topics)',
    table: 'dod_sbir_topics',
    column: 'synced_at',
    staleDays: 2,
    refreshWith: 'sync-dod-sbir stays ENABLED. HTTP 503 is degraded, not a reason to park. Do not apply 20261118_park_false_green_freshness.sql to disable this job.',
  },
  // ── Data-age alarm (2026-11-25) ─────────────────────────────────────────────────────────
  {
    // The registration mirror behind lookup_sam_entity / research-mode identity. TWO writers refresh synced_at: the monthly
    // public extract (scripts/import-sam-entity-extract.mjs, source='sam_public_extract') and the entity-API sweep
    // (sync-gov-buyer-data ?pull=entities, source='sam_entity_api'). This check used to read ONLY the extract rows, so on
    // 2026-11-29 it reported 94 days old while the API sweep had refreshed 904,116 of 966,321 rows in November (a false
    // alarm). It now judges COVERAGE across both writers: fresh when ≥80% of all rows were synced in the last 35 days.
    key: 'sam_entities_registrations',
    name: 'SAM entity registrations (sam_entities mirror: monthly extract + entity-API sweep)',
    table: 'sam_entities',
    column: 'synced_at',
    staleDays: 35,
    label: 'coverage',
    coverage: { minFraction: 0.8 },
    refreshWith: 'check the entity-API sweep (sync-gov-buyer-data ?pull=entities, sam_entity_sync state) in cron_job_runs; the monthly extract workflow (.github/workflows/sam-entity-extract.yml, plan mode first) is the bulk path',
  },
  {
    // The entity-API sweep's OWN clock. The coverage check above cannot see this sweep stop: ~904K rows carry the monthly
    // extract's 2026-11-27 stamp, so a sweep that writes nothing for a month still reads 80%+ fresh. Filtering to
    // source='sam_entity_api' reads only rows the sweep wrote (entityToRow stamps source on every upsert). The sweep runs
    // twice a day; this daily check (13:05 UTC) sees at most ~12h of age when healthy, so 20h is one missed pass.
    key: 'sam_entities_sweep',
    name: 'SAM entity sweep (newest sam_entity_api row)',
    table: 'sam_entities',
    column: 'synced_at',
    staleDays: 1,
    staleHours: 20,
    notBeforeDays: 35,
    where: { column: 'source', equals: 'sam_entity_api' },
    refreshWith: 'the sweep is sync-gov-buyer-data?pull=entities; verify cron_jobs has an enabled sync-sam-entities row and sam_entities_sync_state.last_synced_at is moving',
  },
  {
    // Open-now notices. The SAM delta/full syncs run several times a day and every new notice gets created_at; two
    // days with no new notice means the sync is down (SAM posts hundreds daily). Keyset index (created_at, notice_id).
    key: 'sam_opportunities_new',
    name: 'SAM opportunities (newest notice created_at)',
    table: 'sam_opportunities',
    column: 'created_at',
    staleDays: 2,
    // Syncs run several times a day and SAM posts on weekends too; 12h without ANY new notice = the sync is down.
    staleHours: 12,
    refreshWith: 'live sync — verify /api/cron/sync-sam-opportunities-delta / -full in cron_job_runs; sam-sync-watchdog',
  },
  {
    // Coming back / expiring contracts. sync-recompete-contracts runs hourly over NAICS slices and stamps
    // last_synced_at on each row it touches; 2 days without any touch = the sync is down.
    key: 'recompete_opportunities_sync',
    name: 'Recompete contracts (recompete_opportunities.last_synced_at, hourly sync)',
    table: 'recompete_opportunities',
    column: 'last_synced_at',
    staleDays: 2,
    refreshWith: 'live sync — verify /api/cron/sync-recompete-contracts in cron_job_runs',
  },
  {
    // Coming soon. Forecast feeds sync on different cadences (daily crons + weekly/monthly publishers). ⚠️ This is an
    // ALL-FEEDS-DOWN floor only: one healthy feed keeps it green while another feed is dead. Per-feed currency is
    // self-reported by some feeds into data_source_instances; a per-feed alarm is a follow-up (not this check).
    key: 'agency_forecasts_sync',
    name: 'Agency forecasts (agency_forecasts.last_synced_at, newest across feeds)',
    table: 'agency_forecasts',
    column: 'last_synced_at',
    staleDays: 7,
    refreshWith: 'live sync — verify /api/cron/sync-forecasts and the doj/nasa/hhs forecast syncs in cron_job_runs',
  },
];

export type LiveSyncVerdict =
  | { status: 'fresh'; ageDays: number; ageHours: number }
  | { status: 'stale'; ageDays: number; ageHours: number }
  | { status: 'no_timestamp' }
  | { status: 'unreadable'; error: string };

/** Classify one check from its read. A read error or missing clock is never fresh. */
export function classifyLiveSync(
  check: LiveSyncCheck,
  read: { error?: { message?: string } | null; timestamp?: string | null },
  nowMs: number = Date.now(),
): LiveSyncVerdict {
  if (read.error) return { status: 'unreadable', error: read.error.message || 'read failed' };
  const t = read.timestamp ? Date.parse(read.timestamp) : NaN;
  if (!Number.isFinite(t)) return { status: 'no_timestamp' };
  const ageDays = Math.round((nowMs - t) / 86_400_000);
  const ageHours = Math.round(((nowMs - t) / 3_600_000) * 10) / 10;
  const isStale = check.staleHours != null ? nowMs - t > check.staleHours * 3_600_000 : ageDays > check.staleDays;
  return isStale ? { status: 'stale', ageDays, ageHours } : { status: 'fresh', ageDays, ageHours };
}
