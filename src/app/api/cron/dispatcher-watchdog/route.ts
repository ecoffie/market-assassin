/**
 * Dispatcher watchdog — the NATIVE backstop for the cron dispatcher.
 *
 * The cron dispatcher (`/api/cron/dispatch`, docs/PRD-cron-dispatcher.md) is now a
 * SINGLE POINT OF FAILURE: ~20 logical jobs (precompute, syncs, health checks, and
 * the briefing-watchdog itself) fire only when the dispatcher tick runs. The PRD
 * called for a watchdog kept on its OWN native cron so it survives a dispatcher
 * failure — but in Phase 1 the briefing-watchdog got migrated ONTO the dispatcher
 * (scripts/migrate-crons-phase1.ts), so if the dispatcher stops, nothing notices.
 *
 * This route is that missing native backstop. It is scheduled directly in
 * vercel.json (NOT via cron_jobs), so it runs independently of the dispatcher and
 * can detect — and nudge — a dispatcher that has stopped firing.
 *
 * Checks (read-only against cron_jobs / cron_job_runs):
 *   1. LIVENESS  — has ANY job started in the last LIVENESS_MINUTES? If not, the
 *      dispatcher tick is probably dead. This is the headline SPOF signal. On a
 *      liveness miss we POKE `/api/cron/dispatch?tick=hour` to recover a transient
 *      skip, then alert.
 *   2. OVERDUE   — enabled daily-style jobs whose scheduled time passed today and
 *      that haven't run (via the dispatcher's own isMissed()).
 *   3. STUCK     — a run that grabbed the lock and never released it (locked_at far
 *      past timeout_ms → its route hung or the process died mid-run).
 *   4. FAILING   — jobs that have NOT recovered: their most recent run failed AND
 *      they have failed FAILING_STREAK_THRESHOLD times in a row. Read from
 *      cron_job_runs, not the sticky cron_jobs.last_status, so a transient blip
 *      that self-heals on the next run does not alert every 3h until the next day.
 *   5. UNCLOSED  — cron_job_runs rows still `running` / `dispatched` past the job's timeout_ms
 *      plus a margin: a run the platform killed never closes its row, and FAILING reads only
 *      error/timeout. Read-only detection — the rows are reported, never mutated. `dispatched`
 *      is judged only for jobs proven to self-report (src/lib/cron/unclosed-runs.ts); a read
 *      failure reports the check as UNKNOWN (null), never as "nothing unclosed".
 *
 * NOTIFICATIONS ARE INCIDENT-BASED (src/lib/cron/watchdog-incidents.ts, 2026-10-05). This
 * route used to post to Slack on EVERY 3-hourly pass while a problem existed — replaying it
 * over cron_job_runs gave 32 posts from 2026-10-01 09:00 to 10-05 06:00, 31 of them the same
 * unchanged saved-search-alerts failure. Now: one post when an incident opens, again only on a
 * material change / worsening customer impact, one recovery post, and unchanged incidents in
 * one daily summary. Only CONFIRMED recipient suppression (saved-search recipient_suppressed)
 * is listed as an actionable item rather than an outage; a suppression LOOKUP failure, a
 * synthetic address or an unknown block (email_send_rejected) is a processing incident.
 * Detection is unchanged and every failed run stays in cron_job_runs. If the incident store
 * (ops_incidents) is unavailable it falls back to the legacy every-pass alert — monitoring never
 * goes silent because its dedupe is down. Delivery is at-least-once, not exactly-once: see
 * "DELIVERY GUARANTEES AND RESIDUAL RISK" in watchdog-incidents.ts.
 * `?dry_run=true` previews the incident decisions without writing or posting.
 *
 * Auth: CRON_SECRET bearer (Vercel cron) OR ?password=ADMIN_PASSWORD (manual).
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { OPS_INCIDENT_MARKER } from '@/lib/ops/alert-incidents';
import { sendOpsAlert } from '@/lib/ops-alert';
import { isMissed } from '@/lib/cron/cron-expr';
import { classifyObservation, runWatchdogIncidents, type WatchdogObservation } from '@/lib/cron/watchdog-incidents';
import { createSupabaseIncidentStore } from '@/lib/cron/watchdog-incident-store';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import {
  findUnclosedRuns,
  describeUnclosed,
  isLongJob,
  LONG_JOB_ACK_MS,
  SELF_REPORT_STATUSES,
  SELF_REPORT_EVIDENCE_LOOKBACK_DAYS,
  UNCLOSED_LOOKBACK_HOURS,
  type OpenRunRow,
  type UnclosedJobFinding,
} from '@/lib/cron/unclosed-runs';

import { LIVE_SYNC_CHECKS } from '@/lib/data-sources/live-sync-checks';
import {
  EXPECTED_ENABLED_JOBS,
  SWEEP_CLOCK_WINDOW_DAYS,
  assessEntitySweep,
  describeStalledSweep,
  findMissingExpectedJobs,
  toStalledSweepStatus,
  type EntitySweepReport,
  type MissingJobFinding,
  type StalledSweepStatus,
  type SweepSliceRow,
} from '@/lib/sam/entity-sweep-guard';
import { SAM_ENTITY_JOB } from '@/lib/sam/entity-sync-outcome';

const INCIDENT_SOURCE = 'dispatcher-watchdog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const ALERT_TO = process.env.WATCHDOG_ALERT_EMAIL || 'eric@govcongiants.com';

// The dispatcher ticks hourly. If nothing has run in this long, it's almost
// certainly not firing (vs. a one-hour Vercel hiccup, which isMissed catch-up
// absorbs). 150 min = 2.5h leaves margin for a single skipped tick.
const LIVENESS_MINUTES = 150;

// Grace before an enabled daily job counts as "overdue". The dispatcher ticks
// hourly and runs a 06:00 job at ~06:01, but this watchdog runs on its own native
// cron near the top of the hour — so without a grace it races the dispatcher and
// flags a job overdue for the ~1 min before the tick runs it (a daily false alarm,
// seen 2026-07-19: checked 06:00:46, jobs dispatched 06:01:18). 15 min comfortably
// covers dispatcher/Vercel-cron jitter; a genuinely stuck dispatcher is caught by
// the separate LIVENESS check, so a longer grace here costs no real detection.
const OVERDUE_GRACE_MINUTES = 15;

// STUCK HANDOFF. A multi-window job (e.g. weekly-alerts-mon, every 10 min 00:00–00:30) self-reports
// `continuing` when it hands work to its next window. If no later window ever runs, nothing else alarms:
// `continuing` is not a failure, and OVERDUE (isMissed) only covers single-time daily schedules. So a job
// whose NEWEST run is still `continuing` past its timeout + this margin is flagged.
const STUCK_HANDOFF_MARGIN_MS = 60 * 60_000;
const HANDOFF_LOOKBACK_HOURS = 48;

// How many CONSECUTIVE failed runs before a job counts as "failing".
//
// `cron_jobs.last_status` is STICKY — it holds 'error' until the job's next
// scheduled fire. A daily job that fails once therefore re-alerted on every one of
// this watchdog's 3-hourly passes (~8 identical emails) for a failure that was long
// over, and kept doing so even after the job had already succeeded again.
//
// So the FAILING check no longer reads last_status. It reads cron_job_runs and
// alerts only when a job has NOT recovered — no success recorded after its most
// recent failure — AND has failed this many times since its last success. A
// transient upstream blip that self-heals on the next run (e.g. sync-dibbs
// "STARVED: fetched 1", 2026-08-16 → success 2026-08-17) stays silent; a job that
// is genuinely stuck still alerts on its second consecutive failure.
const FAILING_STREAK_THRESHOLD = 2;

// How far back to look for failed runs. Bounded by TIME, not row count: the
// registry logs ~2,300 runs/day across 79 jobs, so a fixed row cap (e.g. 400) is
// consumed by the chatty minute-tick jobs and silently drops quiet daily jobs out
// of this check entirely. Only FAILED runs are fetched (2 in the last 7 days), so
// this stays a tiny query.
const FAILURE_LOOKBACK_HOURS = 72;

interface CronJob {
  job_name: string;
  cron_expr: string;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  locked_at: string | null;
  timeout_ms: number;
}

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const password = searchParams.get('password');
  const cronSecret = request.headers.get('authorization')?.replace('Bearer ', '');
  const dryRun = searchParams.get('dry_run') === 'true';
  const isVercelCron = hasValidCronSecret(request);

  const authorized =
    password === ADMIN_PASSWORD ||
    (process.env.CRON_SECRET && cronSecret === process.env.CRON_SECRET) ||
    isVercelCron;
  if (!authorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 });
  }

  const now = new Date();

  // 1) Liveness — most recent run across ALL jobs.
  const { data: lastRun } = await supabase
    .from('cron_job_runs')
    .select('started_at')
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: jobs, error: jobsErr } = await supabase
    .from('cron_jobs')
    .select('job_name, cron_expr, enabled, last_run_at, last_status, locked_at, timeout_ms')
    .eq('enabled', true);
  if (jobsErr) {
    return NextResponse.json({ error: `Failed to read cron_jobs: ${jobsErr.message}` }, { status: 500 });
  }
  const enabledJobs = (jobs || []) as CronJob[];

  // FAILING is computed from actual run history, not the sticky last_status.
  // Failures are rare, so fetch only those, then confirm whether each candidate has
  // succeeded since. This avoids pulling thousands of successful runs.
  const lookbackFrom = new Date(now.getTime() - FAILURE_LOOKBACK_HOURS * 3600_000).toISOString();
  const { data: failedRuns, error: failedRunsErr } = await supabase
    .from('cron_job_runs')
    .select('job_name, started_at, status, error')
    .in('status', ['error', 'timeout'])
    .gte('started_at', lookbackFrom)
    .order('started_at', { ascending: false });
  // Surface rather than swallow: a failed read here yields data=null, which would
  // look identical to "nothing is failing" and silence the watchdog exactly when it
  // matters most.
  if (failedRunsErr) {
    return NextResponse.json(
      { error: `Failed to read cron_job_runs: ${failedRunsErr.message}` },
      { status: 500 },
    );
  }

  // job_name → its failure timestamps in the window, newest first.
  type FailedRun = { job_name: string; started_at: string; status: string | null; error: string | null };
  const failuresByJob = new Map<string, string[]>();
  // Newest failed run per job — its status + error identify the incident.
  const newestFailure = new Map<string, FailedRun>();
  for (const r of (failedRuns || []) as FailedRun[]) {
    const list = failuresByJob.get(r.job_name);
    if (list) list.push(r.started_at);
    else failuresByJob.set(r.job_name, [r.started_at]);
    if (!newestFailure.has(r.job_name)) newestFailure.set(r.job_name, r);
  }

  // For each job that failed at all, find its most recent SUCCESS so we can tell a
  // recovered blip from a job that is still down. One query per candidate, and
  // candidates are rare (2 jobs over the last 7 days).
  const notRecovered: string[] = [];
  // One incident per condition: a job that raised its OWN ops incident for this failure (src/lib/ops/alert-incidents.ts)
  // marks its reportCronOutcome note with OPS_INCIDENT_MARKER. That incident owns the failure; opening a second
  // `failing:<job>` incident here would page twice for one problem (ops alert audit 2026-11-29, noise #5).
  const opsIncidentOwned: string[] = [];
  for (const [jobName, failureTimes] of failuresByJob) {
    if (newestFailure.get(jobName)?.error?.startsWith(OPS_INCIDENT_MARKER)) {
      opsIncidentOwned.push(jobName);
      continue;
    }
    const { data: lastSuccess, error: lastSuccessErr } = await supabase
      .from('cron_job_runs')
      .select('started_at')
      .eq('job_name', jobName)
      .eq('status', 'success')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    // On a read failure, fail LOUD: we know this job has failures but cannot prove
    // it recovered, so report it rather than silently dropping it from the alert.
    if (lastSuccessErr) {
      notRecovered.push(jobName);
      continue;
    }

    // Recovered: a success landed after the newest failure → stay silent.
    const lastSuccessAt = lastSuccess?.started_at ?? null;
    if (lastSuccessAt && lastSuccessAt > failureTimes[0]) continue;

    // Still failing: count consecutive failures since that last success.
    const streak = lastSuccessAt
      ? failureTimes.filter((t) => t > lastSuccessAt).length
      : failureTimes.length;
    if (streak >= FAILING_STREAK_THRESHOLD) notRecovered.push(jobName);
  }
  const notRecoveredSet = new Set(notRecovered);

  // ATTRIBUTED PER-SEARCH CLASSES ON A NON-ERROR RUN (PR #2234). saved-search-alerts now records
  //   - confirmed suppressions / invalid saved searches (action items) on a `success` run, and
  //   - attributed per-search processing failures (opportunity_query_failed, …) on a `partial` run,
  // and the failure query above reads only error/timeout. Without this both went silent in Slack.
  // Read success/partial rows that CARRY a class list (free-text summaries are skipped), keep the
  // newest per enabled job, and raise it only while it is still that job's newest run. The incident
  // layer classifies it exactly as before: action items alone → "🛡️ suppression opened"; any
  // processing class → a processing incident. Same `failing:<job>` key, so open incidents continue.
  // A read failure here is logged, never fatal: it must not block outage monitoring.
  const enabledNames = new Set(enabledJobs.map((j) => j.job_name));
  const attributedRuns = new Map<string, FailedRun>();
  const { data: notedRuns, error: notedErr } = await supabase
    .from('cron_job_runs')
    .select('job_name, started_at, status, error')
    .in('status', ['success', 'partial'])
    .not('error', 'is', null)
    .gte('started_at', lookbackFrom)
    .order('started_at', { ascending: false });
  if (notedErr) console.error('[dispatcher-watchdog] attributed-run read failed:', notedErr.message);
  const seen = new Set<string>();
  for (const r of (notedRuns || []) as FailedRun[]) {
    if (seen.has(r.job_name) || notRecoveredSet.has(r.job_name) || !enabledNames.has(r.job_name)) continue;
    seen.add(r.job_name);
    const c = classifyObservation({ key: `failing:${r.job_name}`, kind: 'failing', status: r.status, error: r.error });
    if (c.signature.includes('|msg:')) continue; // free text, not a class list
    const raise = c.actionItemsOnly || (r.status === 'partial' && Object.keys(c.processing).length > 0);
    if (raise) attributedRuns.set(r.job_name, r);
  }
  for (const [jobName, r] of [...attributedRuns]) {
    const { data: newest, error: newestErr } = await supabase
      .from('cron_job_runs')
      .select('started_at')
      .eq('job_name', jobName)
      .in('status', ['success', 'error', 'partial', 'timeout'])
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (newestErr || !newest || newest.started_at !== r.started_at) attributedRuns.delete(jobName);
  }

  // 5) UNCLOSED — runs that never reached a terminal status (read-only).
  // Unknown is never zero: any read failure makes the whole check `null` + an error, so the
  // response can never claim "nothing unclosed" when it could not look.
  let unclosed: UnclosedJobFinding[] | null = null;
  const unclosedErrors: string[] = [];
  {
    const openFrom = new Date(now.getTime() - UNCLOSED_LOOKBACK_HOURS * 3600_000).toISOString();
    const evidenceFrom = new Date(now.getTime() - SELF_REPORT_EVIDENCE_LOOKBACK_DAYS * 86400_000).toISOString();
    const longJobs = enabledJobs.filter((j) => isLongJob(j.timeout_ms));

    // Self-report evidence per long job: the oldest run in the window that a route closed after
    // the dispatcher's ack window. One indexed (job_name, started_at) lookup per long job.
    const selfReportEvidence = new Map<string, string>();
    await Promise.all(longJobs.map(async (j) => {
      const { data, error } = await supabase
        .from('cron_job_runs')
        .select('started_at')
        .eq('job_name', j.job_name)
        .in('status', [...SELF_REPORT_STATUSES])
        .gte('duration_ms', LONG_JOB_ACK_MS)
        .gte('started_at', evidenceFrom)
        .order('started_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error) unclosedErrors.push(`self-report evidence (${j.job_name}): ${error.message}`);
      else if (data?.started_at) selfReportEvidence.set(j.job_name, data.started_at as string);
    }));

    const openRuns: OpenRunRow[] = [];
    // `running` for every job (always anomalous once past its deadline) …
    const { data: running, error: runningErr } = await supabase
      .from('cron_job_runs')
      .select('id, job_name, started_at, status')
      .eq('status', 'running')
      .gte('started_at', openFrom)
      .order('started_at', { ascending: false })
      .limit(1000);
    if (runningErr) unclosedErrors.push(`running rows: ${runningErr.message}`);
    else openRuns.push(...((running || []) as OpenRunRow[]));
    // … `dispatched` only for jobs proven to self-report (for the rest it is the healthy record).
    if (selfReportEvidence.size > 0) {
      const { data: dispatched, error: dispatchedErr } = await supabase
        .from('cron_job_runs')
        .select('id, job_name, started_at, status')
        .eq('status', 'dispatched')
        .in('job_name', [...selfReportEvidence.keys()])
        .gte('started_at', openFrom)
        .order('started_at', { ascending: false })
        .limit(1000);
      if (dispatchedErr) unclosedErrors.push(`dispatched rows: ${dispatchedErr.message}`);
      else openRuns.push(...((dispatched || []) as OpenRunRow[]));
    }

    if (unclosedErrors.length === 0) {
      unclosed = findUnclosedRuns({ openRuns, jobs: enabledJobs, selfReportEvidence, now });
    } else {
      console.error('[dispatcher-watchdog] unclosed-run check UNKNOWN:', unclosedErrors.join('; '));
    }
  }

  const lastRunAt = lastRun?.started_at ? new Date(lastRun.started_at) : null;
  const minutesSinceLastRun = lastRunAt
    ? Math.round((now.getTime() - lastRunAt.getTime()) / 60000)
    : null;
  // Only call the dispatcher "down" when there ARE enabled jobs but none has run
  // recently — an empty registry isn't an outage.
  const dispatcherLikelyDown =
    enabledJobs.length > 0 && (minutesSinceLastRun === null || minutesSinceLastRun > LIVENESS_MINUTES);

  // 5) Stuck handoff: the job's NEWEST cron_job_runs row is `continuing` and older than timeout + margin.
  // Keyed on run history (not the sticky cron_jobs.last_status), so a later window that reports anything
  // (success, error, another continuing) clears or replaces it.
  // An auxiliary check: a failed read makes it UNKNOWN (null + stuckHandoffError), never a 500 that would
  // abort the pass and silence the failing / stuck / overdue / dispatcher-down alerts (same pattern as unclosed).
  const found: { job: string; startedAt: string; error: string | null }[] = [];
  const stuckHandoffErrors: string[] = [];
  {
    const since = new Date(now.getTime() - HANDOFF_LOOKBACK_HOURS * 3600_000).toISOString();
    const { data: handoffs, error: handoffErr } = await supabase
      .from('cron_job_runs')
      // truncation-ok: only 'continuing' runs in a 48h window (a few per weekly cycle); used for a distinct job list, not a count.
      .select('job_name, started_at')
      .eq('status', 'continuing')
      .gte('started_at', since)
      .order('started_at', { ascending: false });
    if (handoffErr) stuckHandoffErrors.push(`handoff runs: ${handoffErr.message}`);
    const timeoutByJob = new Map(enabledJobs.map((j) => [j.job_name, j.timeout_ms]));
    const candidates = [...new Set(((handoffs || []) as { job_name: string }[]).map((r) => r.job_name))]
      .filter((name) => timeoutByJob.has(name));
    for (const name of candidates) {
      const { data: newest, error: newestErr } = await supabase
        .from('cron_job_runs')
        .select('job_name, started_at, status, error')
        .eq('job_name', name)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (newestErr) {
        stuckHandoffErrors.push(`newest run (${name}): ${newestErr.message}`);
        continue;
      }
      const n = newest as { started_at: string; status: string; error: string | null } | null;
      if (!n || n.status !== 'continuing') continue;
      const ageMs = now.getTime() - new Date(n.started_at).getTime();
      if (ageMs > (timeoutByJob.get(name) ?? 0) + STUCK_HANDOFF_MARGIN_MS) {
        found.push({ job: name, startedAt: n.started_at, error: n.error });
      }
    }
  }
  // null = the check could not run (see stuckHandoffError); [] = checked, nothing stuck.
  const stuckHandoff: { job: string; startedAt: string; error: string | null }[] | null =
    stuckHandoffErrors.length ? null : found;
  if (stuckHandoff === null) console.error('[dispatcher-watchdog] stuck-handoff check UNKNOWN:', stuckHandoffErrors.join('; '));

  // 2/3/4) Per-job overdue / stuck / failing.
  const overdue: string[] = [];
  const stuck: string[] = [];
  const failing: string[] = [];
  for (const j of enabledJobs) {
    if (notRecoveredSet.has(j.job_name)) failing.push(j.job_name);
    if (j.locked_at) {
      const lockAgeMs = now.getTime() - new Date(j.locked_at).getTime();
      // 3× the job's own timeout → the lock should have auto-expired long ago.
      if (lockAgeMs > j.timeout_ms * 3) stuck.push(j.job_name);
    }
    if (isMissed(j.cron_expr, now, j.last_run_at ? new Date(j.last_run_at) : null, OVERDUE_GRACE_MINUTES)) {
      overdue.push(j.job_name);
    }
  }

  // Self-heal: a liveness miss is most often a single skipped tick — poke the
  // dispatcher so it catches up its missed daily jobs before we wait another cycle.
  let poked = false;
  if (dispatcherLikelyDown && !dryRun) {
    try {
      const origin = new URL(request.url).origin;
      await fetch(`${origin}/api/cron/dispatch?tick=hour`, {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET || ''}`, 'x-dispatcher-watchdog': '1' },
      });
      poked = true;
    } catch {
      // best-effort; the alert below still fires.
    }
  }

  // 6) ENTITY SWEEP — four separate answers (schedule, execution, advancement, coverage).
  // Unknown is never clean: a read failure is `unknown` / `check_failed` and reports guardError.
  let missingJobs: MissingJobFinding[] | null = null;
  let stalledSweep: StalledSweepStatus = { status: 'check_failed', error: 'not run' };
  let scheduleRow: { enabled: boolean; last_run_at: string | null; last_status: string | null } | null = null;
  let scheduleReadError: string | null = null;
  const guardErrors: string[] = [];
  {
    const { data: expectedRows, error: expectedErr } = await supabase
      .from('cron_jobs')
      .select('job_name, enabled, last_run_at, last_status')
      .in('job_name', EXPECTED_ENABLED_JOBS.map((e) => e.job))
      // job_name is UNIQUE, so this equals the filter list and cannot drop a row under the 1,000 cap.
      .limit(EXPECTED_ENABLED_JOBS.length);
    if (expectedErr) {
      scheduleReadError = expectedErr.message;
      guardErrors.push(`expected jobs: ${expectedErr.message}`);
    } else {
      const rows = (expectedRows || []) as Array<{ job_name: string; enabled: boolean; last_run_at: string | null; last_status: string | null }>;
      missingJobs = findMissingExpectedJobs(rows);
      scheduleRow = rows.find((r) => r.job_name === SAM_ENTITY_JOB) ?? null;
    }

    let sliceRows: SweepSliceRow[] | null = null;
    let sliceReadError: string | null = null;
    try {
      // id is the primary key, so pages cannot overlap or skip. The gate scans forward from
      // .select() only, so the waiver sits on that line even though fetchAllPaged wraps it.
      sliceRows = await fetchAllPaged<SweepSliceRow>(() =>
        supabase
          .from('sam_entities_sync_state')
          .select('naics_code, state_code, status, last_synced_at, last_error') // truncation-ok: fetchAllPaged applies .range() until a short page
          .order('id', { ascending: true }),
      );
    } catch (err) {
      sliceReadError = err instanceof Error ? err.message : String(err);
      guardErrors.push(`entity sweep slices: ${sliceReadError}`);
    }
    stalledSweep = toStalledSweepStatus(sliceRows, now.getTime(), sliceReadError);
  }
  const clockSince = new Date(now.getTime() - SWEEP_CLOCK_WINDOW_DAYS * 86_400_000).toISOString();
  const { data: clockRow, error: clockErr } = await supabase
    .from('sam_entities')
    .select('synced_at')
    .eq('source', 'sam_entity_api')
    .gte('synced_at', clockSince)
    .order('synced_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (clockErr) guardErrors.push(`entity sweep clock: ${clockErr.message}`);
  const { data: attemptRow, error: attemptErr } = await supabase
    .from('cron_job_runs')
    .select('started_at')
    .eq('job_name', SAM_ENTITY_JOB)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: successRow, error: successErr } = await supabase
    .from('cron_job_runs')
    .select('started_at')
    .eq('job_name', SAM_ENTITY_JOB)
    .eq('status', 'success')
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const runReadError = attemptErr?.message || successErr?.message || null;
  if (runReadError) guardErrors.push(`entity sweep runs: ${runReadError}`);
  const coverageCheck = LIVE_SYNC_CHECKS.find((c) => c.key === 'sam_entities_registrations');
  const coverageSince = new Date(now.getTime() - (coverageCheck?.staleDays ?? SWEEP_CLOCK_WINDOW_DAYS) * 86_400_000).toISOString();
  const [coverageAll, coverageRecent] = await Promise.all([
    supabase.from('sam_entities').select('synced_at', { count: 'exact', head: true }),
    supabase.from('sam_entities').select('synced_at', { count: 'exact', head: true }).gte('synced_at', coverageSince),
  ]);
  const coverageError = coverageAll.error?.message ?? coverageRecent.error?.message ?? null;
  if (coverageError) guardErrors.push(`entity coverage: ${coverageError}`);
  const entitySweep: EntitySweepReport = assessEntitySweep({
    nowMs: now.getTime(),
    schedule: { readError: scheduleReadError, row: scheduleReadError ? null : scheduleRow ? { enabled: scheduleRow.enabled } : null },
    execution: {
      readError: runReadError,
      attempts: [scheduleRow?.last_run_at ?? null, attemptRow?.started_at ?? null],
      successes: [
        successRow?.started_at ?? null,
        scheduleRow?.last_status === 'success' ? scheduleRow.last_run_at : null,
      ],
    },
    advancement: {
      clockReadError: clockErr?.message ?? null,
      newestSyncedAt: clockErr ? null : ((clockRow as { synced_at?: string | null } | null)?.synced_at ?? null),
      slices: stalledSweep,
    },
    coverage: {
      readError: coverageError,
      fraction: coverageError || coverageAll.count == null || coverageRecent.count == null
        ? null
        : coverageAll.count === 0 ? 0 : coverageRecent.count / coverageAll.count,
      minFraction: coverageCheck?.coverage?.minFraction,
    },
  });
  // A failed read must not look like "nothing found": the incident layer treats a missing
  // observation as recovery. Hold the keys this pass could not check.
  const holdKeys = [
    ...(missingJobs === null ? EXPECTED_ENABLED_JOBS.map((e) => `missing_job:${e.job}`) : []),
    ...(stalledSweep.status === 'check_failed' ? ['stalled_sweep:sam-entities'] : []),
  ];

  // ok is the whole sweep, not only the incident keys. A run that moves slice clocks and writes
  // no sam_entity_api rows is advancement failed, so ok is false, and a failed slice read
  // (check_failed) is a problem too. Incident open/recover still follows observations only.
  const problems = dispatcherLikelyDown || overdue.length > 0 || stuck.length > 0 || failing.length > 0
    || (unclosed?.length ?? 0) > 0 || (stuckHandoff?.length ?? 0) > 0
    || (missingJobs?.length ?? 0) > 0
    || stalledSweep.status === 'stalled'
    || stalledSweep.status === 'check_failed'
    || entitySweep.execution.status === 'failed'
    || entitySweep.advancement.status === 'failed';

  // Incident observations — one per problem. An empty list still runs, so open incidents
  // that are no longer observed get their single recovery post.
  const observations: WatchdogObservation[] = [];
  if (dispatcherLikelyDown) {
    observations.push({
      key: 'dispatcher_down', kind: 'dispatcher_down',
      detail: `last job run ${minutesSinceLastRun === null ? 'never recorded' : `${minutesSinceLastRun} min ago`}${poked ? '; poked /api/cron/dispatch?tick=hour' : ''}`,
    });
  }
  for (const j of failing) {
    const f = newestFailure.get(j);
    observations.push({
      key: `failing:${j}`, kind: 'failing', jobName: j, status: f?.status ?? null, error: f?.error ?? null,
      detail: f ? `last failed run ${f.started_at.slice(0, 16)}Z (${f.status})` : null,
    });
  }
  for (const [j, r] of attributedRuns) {
    observations.push({
      key: `failing:${j}`, kind: 'failing', jobName: j, status: r.status, error: r.error,
      detail: `last run ${r.started_at.slice(0, 16)}Z (${r.status}, attributed per-search classes)`,
    });
  }
  for (const j of stuck) observations.push({ key: `stuck:${j}`, kind: 'stuck', jobName: j });
  for (const j of overdue) observations.push({ key: `overdue:${j}`, kind: 'overdue', jobName: j });
  for (const h of stuckHandoff ?? []) {
    observations.push({
      key: `stuck_handoff:${h.job}`, kind: 'stuck_handoff', jobName: h.job,
      detail: `last run ${h.startedAt.slice(0, 16)}Z handed off (continuing) and no later window ran${h.error ? `: ${h.error}` : ''}`,
    });
  }
  for (const u of unclosed ?? []) {
    observations.push({ key: `unclosed:${u.job_name}:${u.status}`, kind: 'unclosed', jobName: u.job_name, detail: describeUnclosed(u) });
  }

  for (const m of missingJobs ?? []) {
    observations.push({ key: `missing_job:${m.job}`, kind: 'missing_job', jobName: m.job, detail: `cron_jobs row ${m.state}: ${m.why}` });
  }
  if (stalledSweep.status === 'stalled') {
    observations.push({ key: 'stalled_sweep:sam-entities', kind: 'stalled_sweep', jobName: 'sync-sam-entities', detail: describeStalledSweep(stalledSweep) });
  }

  const incidents = await runWatchdogIncidents({
    store: createSupabaseIncidentStore(supabase),
    source: INCIDENT_SOURCE,
    observations,
    holdKeys,
    now,
    preview: dryRun,
    send: (msg) => sendOpsAlert({ to: ALERT_TO, transactional: true, emailType: 'dispatcher_watchdog', ...msg }),
  });
  if (!incidents.storeAvailable) {
    console.error('[dispatcher-watchdog] incident store unavailable — legacy every-pass alert:', incidents.error);
  }

  // LEGACY FALLBACK — only when the incident store cannot be read.
  if (problems && !dryRun && !incidents.storeAvailable) {
    const lines: string[] = [];
    if (dispatcherLikelyDown) {
      lines.push(
        `<p><strong>🔴 DISPATCHER LIKELY DOWN</strong> — last job run ${
          minutesSinceLastRun === null ? 'never recorded' : `${minutesSinceLastRun} min ago`
        } (threshold ${LIVENESS_MINUTES} min). ${poked ? 'Poked /api/cron/dispatch?tick=hour to recover.' : ''}</p>`,
      );
    }
    if (failing.length) lines.push(`<p><strong>❌ Failing (last run errored):</strong> ${failing.join(', ')}</p>`);
    if (stuck.length) lines.push(`<p><strong>🔒 Stuck (lock never released):</strong> ${stuck.join(', ')}</p>`);
    if (overdue.length) lines.push(`<p><strong>⏰ Overdue (daily job past due, not run today):</strong> ${overdue.join(', ')}</p>`);
    if (stuckHandoff?.length) lines.push(`<p><strong>⏸️ Stuck handoff (continuing, no later window ran):</strong> ${stuckHandoff.map((h) => h.job).join(', ')}</p>`);
    if (missingJobs?.length) lines.push(`<p><strong>🕳️ Expected cron job missing:</strong> ${missingJobs.map((m) => `${m.job} (${m.state})`).join(', ')}</p>`);
    if (stalledSweep.status === 'stalled') lines.push(`<p><strong>🧊 SAM entity sweep stalled:</strong> ${describeStalledSweep(stalledSweep)}</p>`);
    if (unclosed?.length) lines.push(`<p><strong>🧟 Unclosed runs (still running/dispatched past timeout):</strong> ${unclosed.map((u) => `${u.job_name} (${u.status} ×${u.runs})`).join(', ')}</p>`);

    await sendOpsAlert({
      to: ALERT_TO,
      transactional: true,
      emailType: 'dispatcher_watchdog',
      subject: `⚠️ Cron dispatcher health alert${dispatcherLikelyDown ? ' — DISPATCHER DOWN' : ''} (incident dedupe unavailable)`,
      html: `<h2>Cron dispatcher watchdog</h2>${lines.join('')}<p style="color:#888">Enabled jobs: ${enabledJobs.length}. Checked ${now.toISOString()}.</p>`,
      text: `Cron dispatcher health alert. down=${dispatcherLikelyDown} failing=[${failing.join(',')}] stuck=[${stuck.join(',')}] overdue=[${overdue.join(',')}] unclosed=[${(unclosed ?? []).map((u) => `${u.job_name}:${u.status}`).join(',')}] stuck_handoff=[${(stuckHandoff ?? []).map((h) => h.job).join(',')}]`,
    });
  }

  return NextResponse.json({
    ok: !problems,
    checkedAt: now.toISOString(),
    enabledJobs: enabledJobs.length,
    minutesSinceLastRun,
    dispatcherLikelyDown,
    poked,
    failing,
    opsIncidentOwned,
    attributedRuns: [...attributedRuns.keys()],
    stuck,
    overdue,
    stuckHandoff: stuckHandoff ? stuckHandoff.map((h) => h.job) : null,
    stuckHandoffError: stuckHandoffErrors.length ? stuckHandoffErrors.join('; ') : null,
    // null = the check could not run (see unclosedError); [] = checked, nothing unclosed.
    unclosed,
    unclosedError: unclosedErrors.length ? unclosedErrors.join('; ') : null,
    // null = the schedule check could not run (see guardError); [] = checked, nothing missing.
    missingJobs,
    // ok = nothing stalled, stalled = slices stopped, check_failed = the read failed (also guardError).
    stalledSweep,
    entitySweep,
    guardError: guardErrors.length ? guardErrors.join('; ') : null,
    incidents: {
      storeAvailable: incidents.storeAvailable,
      claimed: incidents.claimed,
      silentRepeats: incidents.silentRepeats,
      lostRaces: incidents.lostRaces,
      sent: incidents.sent,
      summarySent: incidents.summarySent,
      // Exhausted / unconfirmed notification retries are exposed, never swallowed.
      abandoned: incidents.abandoned,
      confirmFailed: incidents.confirmFailed,
      ...(dryRun ? { preview: incidents.messages } : {}),
    },
  });
}
