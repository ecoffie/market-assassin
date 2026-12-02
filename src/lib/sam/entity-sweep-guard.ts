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
