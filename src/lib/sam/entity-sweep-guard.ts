/**
 * SAM entity sweep guard: deterministic detectors for the 2026-12-01 incident.
 *
 * The incremental entity sweep (`sync-gov-buyer-data?pull=entities`) had no cron_jobs row. Its only production
 * trigger was an unawaited fetch chained off sync-sam-opportunities. When that fetch stopped landing, nothing
 * alerted: the job-run history had no rows to age, and the coverage check on sam_entities stayed green because
 * 903,866 of ~910k rows still carried the 2026-11-27 extract timestamp.
 *
 * Two pure functions, no I/O, so the dispatcher-watchdog can run them every pass and tests can replay the real rows:
 *   - findMissingExpectedJobs: a job the code self-reports under must have an ENABLED cron_jobs row.
 *   - findStalledSweepSlices:  a slice that is not `complete` must have moved inside the threshold.
 *
 * `in_progress` is the NORMAL resting state of a slice (it means "more pages remain", see entitySliceCheckpoint), so
 * the status alone is never a finding. Only an `in_progress` or `error` slice whose own clock stopped is.
 */
import { SAM_ENTITY_JOB } from '@/lib/sam/entity-sync-outcome';

/**
 * Jobs that MUST have an enabled cron_jobs row. A route that calls reportCronOutcome(JOB) for a job with no row writes
 * to zero rows and reports nothing (cron-self-report.ts swallows it), so a missing row is invisible to every other
 * monitor. Add a job here when its route self-reports and the dispatcher is its intended scheduler.
 */
export const EXPECTED_ENABLED_JOBS: ReadonlyArray<{ job: string; why: string }> = [
  {
    job: SAM_ENTITY_JOB,
    why: 'entity sweep clocked by the dispatcher (supabase/migrations/20261119_sam_entities_incremental_cron.sql); the fetch chained off sync-sam-opportunities is not a schedule',
  },
];

export type MissingJobFinding = { job: string; state: 'missing' | 'disabled'; why: string };

export function findMissingExpectedJobs(
  rows: ReadonlyArray<{ job_name: string; enabled: boolean }>,
  expected: ReadonlyArray<{ job: string; why: string }> = EXPECTED_ENABLED_JOBS,
): MissingJobFinding[] {
  const byName = new Map(rows.map((r) => [r.job_name, r]));
  const out: MissingJobFinding[] = [];
  for (const e of expected) {
    const row = byName.get(e.job);
    if (!row) out.push({ job: e.job, state: 'missing', why: e.why });
    else if (!row.enabled) out.push({ job: e.job, state: 'disabled', why: e.why });
  }
  return out;
}

/**
 * The sweep runs from two chained passes a day (01:00 and 09:00 UTC), so the longest healthy gap is about 16h. 20h
 * leaves four hours of grace and still fires within one missed day. Judged against the slice's own last_synced_at.
 */
export const SWEEP_STALL_HOURS = 20;

export type SweepSliceRow = {
  naics_code: string;
  state_code: string | null;
  status: string | null;
  last_synced_at: string | null;
  last_error?: string | null;
};

export type StalledSweepFinding = {
  stalled: number;
  total: number;
  oldestSyncedAt: string | null;
  slices: Array<{ slice: string; status: string; ageHours: number | null; lastError: string | null }>;
};

/** null = nothing stalled. A slice with no clock at all is stalled, never fresh. */
export function findStalledSweepSlices(
  rows: ReadonlyArray<SweepSliceRow>,
  nowMs: number,
  thresholdHours: number = SWEEP_STALL_HOURS,
): StalledSweepFinding | null {
  const slices: StalledSweepFinding['slices'] = [];
  let oldest: number | null = null;
  for (const r of rows) {
    const status = r.status ?? 'unknown';
    if (status === 'complete') continue;
    const t = r.last_synced_at ? Date.parse(r.last_synced_at) : NaN;
    const ageHours = Number.isFinite(t) ? Math.round(((nowMs - t) / 3_600_000) * 10) / 10 : null;
    if (Number.isFinite(t) && nowMs - t <= thresholdHours * 3_600_000 && status !== 'error') continue;
    if (Number.isFinite(t) && (oldest === null || t < oldest)) oldest = t;
    slices.push({ slice: `${r.naics_code}/${r.state_code ?? 'ALL'}`, status, ageHours, lastError: r.last_error ?? null });
  }
  if (slices.length === 0) return null;
  return {
    stalled: slices.length,
    total: rows.length,
    oldestSyncedAt: oldest === null ? null : new Date(oldest).toISOString(),
    slices,
  };
}

export function describeStalledSweep(f: StalledSweepFinding): string {
  const worst = f.slices.map((s) => s.ageHours).filter((h): h is number => h !== null).sort((a, b) => b - a)[0];
  return `${f.stalled} of ${f.total} entity sweep slices not complete and not advanced${worst !== undefined ? ` (oldest ${worst}h)` : ''}; check the sync-sam-entities schedule and the chain from sync-sam-opportunities`;
}

/**
 * The sweep clock query is `max(synced_at) where source = sam_entity_api`. Prod EXPLAIN (2026-12-02, read-only)
 * uses Index Scan Backward on idx_sam_entities_synced_at and filters source, so a sweep whose rows are old walks
 * a large span of the index. Bounding synced_at to this many days lets that scan stop. 35 days is the coverage
 * window. A row inside the bound is still judged against SWEEP_STALL_HOURS; no row inside the bound is FAILED.
 */
export const SWEEP_CLOCK_WINDOW_DAYS = 35;

/** Share of sam_entities rows that must be inside the coverage window. Same number as sam_entities_registrations. */
export const SWEEP_COVERAGE_MIN_FRACTION = 0.8;

export type StalledSweepStatus =
  | { status: 'ok' }
  | ({ status: 'stalled' } & StalledSweepFinding)
  | { status: 'check_failed'; error: string };

/** A read error is check_failed. An empty finding is ok. A finding is stalled. Never one null for both. */
export function toStalledSweepStatus(
  rows: readonly SweepSliceRow[] | null,
  nowMs: number,
  readError?: string | null,
): StalledSweepStatus {
  if (readError) return { status: 'check_failed', error: readError };
  if (rows == null) return { status: 'check_failed', error: 'slice read returned nothing' };
  const finding = findStalledSweepSlices(rows, nowMs);
  if (!finding) return { status: 'ok' };
  return { status: 'stalled', ...finding };
}

export type GuardLegStatus = 'ok' | 'failed' | 'unknown';

export type EntitySweepReport = {
  schedule: { status: GuardLegStatus; detail: string };
  execution: { status: GuardLegStatus; lastAttempt: string | null; lastSuccess: string | null; detail: string };
  advancement: { status: GuardLegStatus; detail: string };
  coverage: { status: GuardLegStatus; label: 'coverage'; detail: string };
};

function latestIso(times: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const t of times) {
    if (!t) continue;
    const ms = Date.parse(t);
    if (Number.isFinite(ms) && ms >= bestMs) {
      best = t;
      bestMs = ms;
    }
  }
  return best;
}

function withinHours(iso: string | null, nowMs: number, hours: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && nowMs - t <= hours * 3_600_000;
}

/**
 * Four separate answers for one sweep. A run that executes and writes nothing is execution ok and
 * advancement failed. A missing schedule row is schedule failed; execution is failed when no run is
 * recorded and unknown only when the run read itself failed.
 */
export function assessEntitySweep(input: {
  nowMs: number;
  schedule: { readError?: string | null; row: { enabled: boolean } | null };
  execution: {
    readError?: string | null;
    /** Dispatcher last_run_at and cron_job_runs.started_at. The newest is the last attempt. */
    attempts: Array<string | null | undefined>;
    /** cron_job_runs success started_at, and last_run_at when the dispatcher recorded success. */
    successes: Array<string | null | undefined>;
  };
  advancement: {
    clockReadError?: string | null;
    /** Newest source=sam_entity_api synced_at inside SWEEP_CLOCK_WINDOW_DAYS. Null means none in the window. */
    newestSyncedAt: string | null;
    slices: StalledSweepStatus;
  };
  coverage: { readError?: string | null; fraction: number | null; minFraction?: number };
}): EntitySweepReport {
  const schedule: EntitySweepReport['schedule'] = input.schedule.readError
    ? { status: 'unknown', detail: `schedule read failed: ${input.schedule.readError}` }
    : !input.schedule.row
      ? { status: 'failed', detail: `${SAM_ENTITY_JOB} has no cron_jobs row` }
      : input.schedule.row.enabled
        ? { status: 'ok', detail: `${SAM_ENTITY_JOB} cron_jobs row is enabled` }
        : { status: 'failed', detail: `${SAM_ENTITY_JOB} cron_jobs row is disabled` };

  const lastAttempt = latestIso(input.execution.attempts);
  const lastSuccess = latestIso(input.execution.successes);
  const execution: EntitySweepReport['execution'] = input.execution.readError
    ? { status: 'unknown', lastAttempt, lastSuccess, detail: `run read failed: ${input.execution.readError}` }
    : withinHours(lastAttempt, input.nowMs, SWEEP_STALL_HOURS)
      ? { status: 'ok', lastAttempt, lastSuccess, detail: `last attempt ${lastAttempt}; last success ${lastSuccess ?? 'none'}` }
      : {
          status: 'failed',
          lastAttempt,
          lastSuccess,
          detail: lastAttempt
            ? `last attempt ${lastAttempt} is older than ${SWEEP_STALL_HOURS}h`
            : 'no run recorded in cron_jobs or cron_job_runs',
        };

  const clockOld = !input.advancement.clockReadError && (
    !input.advancement.newestSyncedAt || !withinHours(input.advancement.newestSyncedAt, input.nowMs, SWEEP_STALL_HOURS)
  );
  const slicesStalled = input.advancement.slices.status === 'stalled';
  const slicesUnknown = input.advancement.slices.status === 'check_failed';
  const clockUnknown = !!input.advancement.clockReadError;
  let advancement: EntitySweepReport['advancement'];
  if (clockOld || slicesStalled) {
    const parts: string[] = [];
    if (!input.advancement.newestSyncedAt) parts.push(`no sam_entity_api row with synced_at in the last ${SWEEP_CLOCK_WINDOW_DAYS} days`);
    else if (clockOld) parts.push(`newest sam_entity_api synced_at ${input.advancement.newestSyncedAt} is older than ${SWEEP_STALL_HOURS}h`);
    if (slicesStalled && input.advancement.slices.status === 'stalled') parts.push(describeStalledSweep(input.advancement.slices));
    advancement = { status: 'failed', detail: parts.join('; ') };
  } else if (clockUnknown || slicesUnknown) {
    const why = input.advancement.clockReadError
      || (input.advancement.slices.status === 'check_failed' ? input.advancement.slices.error : 'read failed');
    advancement = { status: 'unknown', detail: `advancement read failed: ${why}` };
  } else {
    advancement = { status: 'ok', detail: `newest sam_entity_api synced_at ${input.advancement.newestSyncedAt}` };
  }

  const min = input.coverage.minFraction ?? SWEEP_COVERAGE_MIN_FRACTION;
  const coverage: EntitySweepReport['coverage'] = input.coverage.readError || input.coverage.fraction == null
    ? { status: 'unknown', label: 'coverage', detail: `coverage read failed${input.coverage.readError ? `: ${input.coverage.readError}` : ''}` }
    : input.coverage.fraction >= min
      ? { status: 'ok', label: 'coverage', detail: `${Math.round(input.coverage.fraction * 1000) / 10}% of sam_entities rows are inside ${SWEEP_CLOCK_WINDOW_DAYS} days (minimum ${Math.round(min * 1000) / 10}%)` }
      : { status: 'failed', label: 'coverage', detail: `${Math.round(input.coverage.fraction * 1000) / 10}% of sam_entities rows are inside ${SWEEP_CLOCK_WINDOW_DAYS} days (minimum ${Math.round(min * 1000) / 10}%)` };

  return { schedule, execution, advancement, coverage };
}
