/**
 * Weekly awards ingest — self-recorded ADVANCEMENT (2026-11-29).
 *
 * Why: a green workflow / cron_job_runs status is not success. On 2026-11-22 the run was green while DoD's dense
 * frontier had not moved for four weeks (tasks/awards-dod-publication-lag-2026-11-29.md). The ingest now records what
 * it actually changed, right after its MERGE (before the completeness / capped-laggard gates, so a run that later
 * fails still records its advancement), in a versioned block on data_sources[bq_awards].notes — beside the clock block.
 * check-data-freshness reads it daily and alerts through the existing ops channel.
 *
 * Findings (classifyAdvancement):
 *   zero_advancement   the run inserted no rows AND MAX(action_date) did not move
 *   dod_lag_over_cap   today − DoD's dense frontier (re-measured after the MERGE) > DOD_LAG_CAP_DAYS.
 *                      DoD publishes on a ~90-day delay; the cap leaves room for that plus a two-week slack. A finding
 *                      can be source-side (USASpending not publishing) — the alert says to compare source counts.
 *   dod_unmeasured     the frontier could not be measured (never read as "current")
 *   stale_record       the last advancement record is older than the weekly cadence allows
 */

export const DOD_LAG_CAP_DAYS = 110;
export const ADVANCEMENT_STALE_DAYS = 9;

export interface AwardsIngestAdvancement {
  runAt: string;
  window: { from: string; to: string };
  rowsInserted: number;
  rowsUpdated: number;
  maxActionDateBefore: string;
  maxActionDateAfter: string;
  dodFrontier: string | null;
  dodLagDays: number | null;
  catchUps: Array<{ cohort: string; from: string; to: string }>;
}

const START = '[awards-ingest-advancement:v1]';
const END = '[/awards-ingest-advancement]';
const PATTERN = /\n?\[awards-ingest-advancement:v1\]\n([\s\S]*?)\n\[\/awards-ingest-advancement\]\n?/;

export function encodeAdvancement(notes: string | null, adv: AwardsIngestAdvancement): string {
  const rest = (notes ?? '').replace(PATTERN, '\n').trim();
  const block = `${START}\n${JSON.stringify(adv)}\n${END}`;
  return rest ? `${rest}\n\n${block}` : block;
}

export function decodeAdvancement(notes: string | null | undefined): AwardsIngestAdvancement | null {
  const m = notes?.match(PATTERN);
  if (!m) return null;
  try {
    const v = JSON.parse(m[1]) as AwardsIngestAdvancement;
    return typeof v.runAt === 'string' && Number.isFinite(v.rowsInserted) && typeof v.maxActionDateAfter === 'string' ? v : null;
  } catch { return null; }
}

const days = (a: string, b: string) => Math.round((Date.parse(`${a.slice(0, 10)}T00:00:00Z`) - Date.parse(`${b.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

export function dodLagDays(today: string, frontier: string | null): number | null {
  return frontier ? days(today, frontier) : null;
}

export interface AdvancementFinding { code: 'zero_advancement' | 'dod_lag_over_cap' | 'dod_unmeasured' | 'stale_record' | 'missing_record'; detail: string }

/**
 * Runs stamped (v1 clock block, mergedAt) on or after this instant are expected to have written an advancement record.
 * Earlier stamped runs predate the record, so their absence is not a finding. The first weekly run after this PR ships
 * is Sunday 2026-12-06 (workflow cron '0 14 * * 0').
 */
export const ADVANCEMENT_RECORD_SINCE = '2026-12-04T00:00:00.000Z';

/**
 * `clocks` is the v1 clock block (decodeAwardsIngestClocks), never the legacy last_built synthesis. When the latest
 * stamped run (mergedAt, on or after ADVANCEMENT_RECORD_SINCE) left no record of its own, that is `missing_record`:
 * its advancement write failed, or it was a full `--from` backfill (which stamps clocks but is not the weekly signal).
 * Without that, a failed write with no earlier record would be silent (Grok datacore on #2699).
 * A null record with no qualifying stamped run → no findings (the run predates this record).
 */
export function classifyAdvancement(
  adv: AwardsIngestAdvancement | null,
  now: Date,
  clocks: { mergedAt: string } | null = null,
): AdvancementFinding[] {
  const out: AdvancementFinding[] = [];
  const mergedMs = clocks ? Date.parse(clocks.mergedAt) : NaN;
  if (Number.isFinite(mergedMs) && mergedMs >= Date.parse(ADVANCEMENT_RECORD_SINCE)
    && (!adv || !(Date.parse(adv.runAt) >= mergedMs))) {
    out.push({
      code: 'missing_record',
      detail: `the ingest run stamped at ${clocks!.mergedAt} left no advancement record`
        + (adv ? ` (latest record is from ${adv.runAt})` : ' (none stored)')
        + ': its advancement write failed (see the run log for "advancement record NOT written"), or it was a full --from backfill',
    });
  }
  if (!adv) return out;
  const today = now.toISOString().slice(0, 10);
  const age = days(today, adv.runAt);
  if (age > ADVANCEMENT_STALE_DAYS) out.push({ code: 'stale_record', detail: `last ingest advancement record is ${age} days old (weekly run expected)` });
  if (adv.rowsInserted === 0 && adv.maxActionDateAfter <= adv.maxActionDateBefore) {
    out.push({ code: 'zero_advancement', detail: `the ${adv.runAt.slice(0, 10)} run inserted 0 rows and MAX(action_date) stayed ${adv.maxActionDateAfter}` });
  }
  if (adv.dodFrontier == null) out.push({ code: 'dod_unmeasured', detail: 'DoD dense frontier could not be measured after the MERGE' });
  else {
    const lag = days(today, adv.dodFrontier);
    if (lag > DOD_LAG_CAP_DAYS) out.push({ code: 'dod_lag_over_cap', detail: dodLagDetail(adv.dodFrontier, lag) });
  }
  return out;
}

/** DoD publishes on a ~90-day delay; that much lag is expected and is not a finding. */
export const DOD_EXPECTED_PUBLICATION_DELAY_DAYS = 90;

/** What is known, stated plainly: the expected delay, the excess beyond it, and how to tell ours from the source's. */
export function dodLagDetail(frontier: string, lag: number): string {
  const excess = lag - DOD_EXPECTED_PUBLICATION_DELAY_DAYS;
  return `DoD data in the warehouse ends ${frontier}: ${lag} days behind (alert cap ${DOD_LAG_CAP_DAYS}). `
    + `DoD's ~${DOD_EXPECTED_PUBLICATION_DELAY_DAYS}-day publication delay is expected, so about ${excess} days are excess, `
    + `unexplained until checked: either USASpending has not published those DoD months yet (source) or our ingest missed them (ours). `
    + `To tell which, compare USASpending's DoD transaction counts for the months after ${frontier} (public spending_by_transaction_count, awarding toptier Department of Defense) with the warehouse's. `
    + `If the source is equally thin, it is a source-side delay; if the source has them, re-pull from the frontier (runbook: tasks/awards-repull-runbook-2026-11-29.md).`;
}
