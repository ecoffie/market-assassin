/**
 * Cron health over a window (G5b). Pure: callers pass cron_jobs rows, cron_job_runs rows and (for resumable jobs)
 * their own run table, this decides what would alert. It ADDS to dispatcher-watchdog (liveness, overdue, stuck,
 * failing streaks, unclosed runs) and does not repeat those checks.
 *
 * Per enabled job, over [from, to):
 *   over_firing        actual starts > 2 x expected + 1 (expected from cron_expr via the dispatcher's own isDue)
 *   under_firing       expected >= 1 and actual starts < half of expected
 *   null_http_status   a finished, non-timeout run with no http_status (the 401-before-handler class)
 *   error_rate         (error + timeout) / finished > 50% with at least 3 finished runs
 *   restart_not_resume a resumable job started 2+ runs in the window that neither completed nor are the one run
 *                      still open: each fire began a fresh full run instead of resuming (ask-mindy-regression, 12-05)
 *
 * A malformed cron_expr gives expected = null: the firing checks are skipped and the job is reported, never "ok".
 */
import { isDue, validateCron } from '@/lib/cron/cron-expr';

export type CronJobRow = { job_name: string; cron_expr: string; enabled: boolean };
export type CronRunRow = {
  job_name: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  http_status: number | null;
};
/** One row per run of a job that spans several fires (e.g. ask_mindy_regression_runs). */
export type ResumableRunRow = { run_id: string; started_at: string; finished_at: string | null; status: string };

/** Jobs whose one logical run spans several fires, and the table holding one row per run. */
export const RESUMABLE_JOBS: Record<string, { table: string }> = {
  'ask-mindy-regression': { table: 'ask_mindy_regression_runs' },
};

export type CronBreach =
  | { kind: 'over_firing'; job: string; expected: number; actual: number }
  | { kind: 'under_firing'; job: string; expected: number; actual: number }
  | { kind: 'null_http_status'; job: string; runs: number }
  | { kind: 'error_rate'; job: string; failed: number; finished: number }
  | { kind: 'restart_not_resume'; job: string; started: number; completed: number; abandoned: number };

export type JobHealth = {
  job: string;
  expected: number | null;
  actual: number;
  finished: number;
  failed: number;
  nullHttp: number;
  /** null when the job is not resumable, or its run table could not be read (then `unknown` says why). */
  resumable: { started: number; completed: number; open: number; abandoned: number } | null;
  unknown: string[];
  breaches: CronBreach[];
};

/** Scheduled fires of `expr` in [from, to), counted minute by minute with the dispatcher's own matcher. */
export function expectedRuns(expr: string, from: Date, to: Date): number | null {
  if (!validateCron(expr).valid) return null;
  let n = 0;
  const start = Math.ceil(from.getTime() / 60_000) * 60_000;
  for (let t = start; t < to.getTime(); t += 60_000) if (isDue(expr, new Date(t))) n += 1;
  return n;
}

const inWindow = (iso: string, from: Date, to: Date) => { const t = Date.parse(iso); return t >= from.getTime() && t < to.getTime(); };

export function evaluateCronHealth(input: {
  jobs: CronJobRow[];
  runs: CronRunRow[];
  from: Date;
  to: Date;
  /** Keyed by job name. A missing key for a RESUMABLE_JOBS entry means its run table was not read: reported unknown. */
  resumableRuns?: Record<string, ResumableRunRow[] | { error: string }>;
}): JobHealth[] {
  const { from, to } = input;
  const byJob = new Map<string, CronRunRow[]>();
  for (const r of input.runs) {
    if (!inWindow(r.started_at, from, to)) continue;
    const list = byJob.get(r.job_name) ?? [];
    list.push(r);
    byJob.set(r.job_name, list);
  }
  const out: JobHealth[] = [];
  for (const j of input.jobs) {
    if (!j.enabled) continue;
    const runs = byJob.get(j.job_name) ?? [];
    const expected = expectedRuns(j.cron_expr, from, to);
    const finishedRuns = runs.filter((r) => r.status !== 'running' && r.status !== 'dispatched');
    const failed = finishedRuns.filter((r) => r.status === 'error' || r.status === 'timeout').length;
    const nullHttp = finishedRuns.filter((r) => r.finished_at && r.status !== 'timeout' && r.http_status == null).length;
    const h: JobHealth = {
      job: j.job_name, expected, actual: runs.length, finished: finishedRuns.length, failed, nullHttp,
      resumable: null, unknown: [], breaches: [],
    };
    if (expected === null) h.unknown.push(`cron_expr "${j.cron_expr}" does not parse`);
    else {
      if (runs.length > 2 * expected + 1) h.breaches.push({ kind: 'over_firing', job: j.job_name, expected, actual: runs.length });
      if (expected >= 1 && runs.length < expected / 2) h.breaches.push({ kind: 'under_firing', job: j.job_name, expected, actual: runs.length });
    }
    if (nullHttp > 0) h.breaches.push({ kind: 'null_http_status', job: j.job_name, runs: nullHttp });
    if (finishedRuns.length >= 3 && failed / finishedRuns.length > 0.5) {
      h.breaches.push({ kind: 'error_rate', job: j.job_name, failed, finished: finishedRuns.length });
    }
    if (RESUMABLE_JOBS[j.job_name]) {
      const rr = input.resumableRuns?.[j.job_name];
      if (!rr) h.unknown.push(`run table ${RESUMABLE_JOBS[j.job_name].table} was not read`);
      else if (!Array.isArray(rr)) h.unknown.push(`run table ${RESUMABLE_JOBS[j.job_name].table}: ${rr.error}`);
      else {
        const started = rr.filter((r) => inWindow(r.started_at, from, to));
        const completed = started.filter((r) => r.status === 'completed').length;
        const open = started.filter((r) => r.status === 'running' && !r.finished_at).length;
        // At most ONE run may legitimately be in progress; every other started run should have completed.
        const abandoned = started.length - completed - Math.min(open, 1);
        h.resumable = { started: started.length, completed, open, abandoned };
        if (abandoned >= 2) {
          h.breaches.push({ kind: 'restart_not_resume', job: j.job_name, started: started.length, completed, abandoned });
        }
      }
    }
    out.push(h);
  }
  return out;
}

export function describeCronBreach(b: CronBreach): string {
  switch (b.kind) {
    case 'over_firing': return `${b.job}: ${b.actual} runs vs ${b.expected} scheduled (over-firing)`;
    case 'under_firing': return `${b.job}: ${b.actual} runs vs ${b.expected} scheduled (under-firing)`;
    case 'null_http_status': return `${b.job}: ${b.runs} finished run(s) with no http_status`;
    case 'error_rate': return `${b.job}: ${b.failed}/${b.finished} finished runs failed`;
    case 'restart_not_resume': return `${b.job}: ${b.started} runs started, ${b.completed} completed, ${b.abandoned} abandoned (restarting instead of resuming)`;
  }
}
