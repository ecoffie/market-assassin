/**
 * Fail-closed rules for the scheduled /forecasts summary build (#1850). Pure, so every branch is unit-tested.
 *
 * The page refuses a summary older than 14 days (FORECAST_SUMMARY_MAX_AGE_MS) and then noindexes itself. Two
 * things keep that from happening silently:
 *   1. The writer never replaces a good summary with a worse one: a truncated read, a read that transferred a
 *      different number of rows than the exact count, or a total far below the last good build is refused, and
 *      the last good summary stays in place.
 *   2. The daily freshness watchdog (/api/cron/check-data-freshness) alerts once the stored summary is about 3 days old, well before the 14-day cutoff, and
 *      whenever it is missing, invalid or truncated.
 */
import { validateStoredForecastSummary, type StoredForecastSummary } from './forecasts-summary';

/** A new total below 80% of the last good build is "unexpectedly low": refuse it and alert. */
export const FORECAST_SUMMARY_LOW_COUNT_RATIO = 0.8;
/** The watchdog alerts at 3 days, 11 days before /forecasts would noindex itself. */
export const FORECAST_SUMMARY_ALERT_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export type ForecastWriteDecision =
  | { write: true; previousTotal: number | null }
  | { write: false; status: 'failed:truncated' | 'failed:transfer-mismatch' | 'skipped-low-count'; reason: string; previousTotal: number | null };

/**
 * Decide whether a freshly built summary may replace the stored one.
 * `transferred` is the number of rows the build actually read (null when the builder did not report it).
 * `previousRaw` is whatever is stored now; an invalid or missing previous value sets no floor.
 */
export function decideForecastWrite(
  next: Pick<StoredForecastSummary, 'total' | 'truncated'>,
  transferred: number | null,
  previousRaw: unknown,
): ForecastWriteDecision {
  const prev = validateStoredForecastSummary(previousRaw);
  // A truncated previous build is not a "last good build", so it sets no floor.
  const previousTotal = prev && !prev.truncated ? prev.total : null;
  if (next.truncated) {
    return { write: false, status: 'failed:truncated', reason: `truncated build (total ${next.total}); previous summary kept`, previousTotal };
  }
  if (transferred !== null && transferred !== next.total) {
    return { write: false, status: 'failed:transfer-mismatch', reason: `read ${transferred} rows but the exact count is ${next.total}; previous summary kept`, previousTotal };
  }
  if (previousTotal !== null && next.total < previousTotal * FORECAST_SUMMARY_LOW_COUNT_RATIO) {
    return {
      write: false,
      status: 'skipped-low-count',
      reason: `total ${next.total} is below ${Math.round(FORECAST_SUMMARY_LOW_COUNT_RATIO * 100)}% of the last good build (${previousTotal}); previous summary kept`,
      previousTotal,
    };
  }
  return { write: true, previousTotal };
}

export type ForecastSummaryProblem = { kind: 'forecast_summary'; message: string; ageDays: number | null };

/** Watchdog check on the stored summary. Returns no problems when it is present, valid, complete and recent. */
export function checkStoredForecastSummary(raw: unknown, now: number): ForecastSummaryProblem[] {
  const p = (message: string, ageDays: number | null = null): ForecastSummaryProblem[] => [{ kind: 'forecast_summary', message, ageDays }];
  if (raw == null) return p('/forecasts summary is missing (the page is noindexed until it is rebuilt)');
  const s = validateStoredForecastSummary(raw);
  if (!s) return p('/forecasts summary has an invalid shape or the wrong version (the page is noindexed)');
  if (s.truncated) return p('/forecasts summary is truncated (the page is noindexed)');
  const age = now - Date.parse(s.builtAt);
  if (!Number.isFinite(age)) return p(`/forecasts summary builtAt is unparseable (${s.builtAt})`);
  if (age > FORECAST_SUMMARY_ALERT_AGE_MS) {
    const days = (age / 86_400_000).toFixed(1);
    return p(`/forecasts summary is ${days} days old (built ${s.builtAt}); the page noindexes at 14 days`, Math.floor(age / 86_400_000));
  }
  return [];
}
