/**
 * What one weekly-alerts run reports to cron_jobs (via reportCronOutcome).
 *
 * The weekly cycle is drained across several windows (Sunday weekly-alerts 23:00–23:50 UTC, Monday
 * weekly-alerts-mon from 00:00). A window that sends users and leaves the rest for the next window is a
 * HANDOFF, not a failure. It used to report partial/503 (Sunday) or error/500 (Monday), so a fully sent cycle
 * (2026-11-29: 1,447 sent) read as a string of failures and check-weekly-cycle printed FAIL.
 *
 *   drained (nothing remaining)                    → success
 *   no progress this run while work remains        → partial (Sunday) / error (Monday): a STALL is a failure
 *   Monday final window and work still remains     → error: the cycle is ending with users unevaluated
 *   progress made, work remains, more windows due  → continuing (non-error handoff)
 */
import type { CronOutcome } from '@/lib/cron-self-report';

/**
 * Minutes after 00:00 UTC on Monday from which a weekly-alerts-mon run is treated as the cycle's FINAL window.
 * Matches the live schedule (Monday windows 00:00–00:30, observed 2026-11-30). If the schedule changes, change
 * this too: an earlier value would turn a legitimate handoff into an error, a later one would delay the error.
 */
export const WEEKLY_FINAL_WINDOW_MINUTE_UTC = 30;

export function weeklyRunOutcome(args: {
  jobName: 'weekly-alerts' | 'weekly-alerts-mon';
  remaining: number;
  attempted: number;
  now?: Date;
}): CronOutcome {
  const { jobName, remaining, attempted } = args;
  if (remaining <= 0) return 'success';
  const monday = jobName === 'weekly-alerts-mon';
  if (attempted <= 0) return monday ? 'error' : 'partial';
  const now = args.now ?? new Date();
  const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (monday && minuteOfDay >= WEEKLY_FINAL_WINDOW_MINUTE_UTC) return 'error';
  return 'continuing';
}

export function weeklyRunMessage(outcome: CronOutcome, alertDate: string, remaining: number, eligible: number): string | undefined {
  if (outcome === 'success') return undefined;
  if (outcome === 'continuing') return `weekly cycle ${alertDate}: handoff, ${remaining} of ${eligible} eligible pending; the next window continues`;
  return `weekly cycle ${alertDate}: ${remaining} of ${eligible} eligible still pending after this run`;
}
