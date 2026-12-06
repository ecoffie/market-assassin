import type { SavedSearchAlertFrequency } from './constants';
import { CONFIG_ACTION_CLASSES, SUPPRESSION_CLASSES } from '@/lib/cron/watchdog-incidents';

/**
 * Per-fetch bound — not the day's work. One invocation keeps requesting the
 * next oldest-due page until the audience is drained or a safety ceiling hits.
 */
export const SAVED_SEARCH_ALERT_BATCH_SIZE = 50;

/**
 * Failure classes that are action items for a recipient or a search owner — never a job outage.
 * Same sets the watchdog / delivery-readiness classifier uses, so the drain outcome and the
 * MCP delivery_state cannot disagree about whether suppressions/config made the job "fail".
 *
 * Measured 2026-11-21: every daily run since 2026-09-30 self-reported `error` because
 * `recipient_suppressed` incremented `failed`, the route returned HTTP 500, and MCP told
 * customers alert delivery was degraded (Sherizan / Mortgage Link1 Claude session).
 */
export const ACTION_ITEM_FAILURE_CLASSES: ReadonlySet<string> = new Set([
  ...SUPPRESSION_CLASSES,
  ...CONFIG_ACTION_CLASSES,
]);

/**
 * Hard row ceiling for a single invocation. Must stay well below a
 * 290s route timeout even if every row is a slow send.
 */
export const SAVED_SEARCH_ALERT_ROW_CEILING = 400;

/** Dispatcher/route timeout for this job. The drain budget stays below it. */
export const SAVED_SEARCH_ALERT_ROUTE_TIMEOUT_MS = 290_000;

/** Leave headroom for the last stamp + reportCronOutcome before the 290s kill. */
export const SAVED_SEARCH_ALERT_TIME_BUDGET_MS = 240_000;

export type SavedSearchAlertFailureClass =
  | 'saved_search_query_failed'
  | 'profile_query_failed'
  | 'opportunity_query_failed'
  | 'forecast_query_failed'
  | 'email_send_failed'
  /** sendEmail returned false and gave no reason (legacy / unclassified block). A processing failure. */
  | 'email_send_rejected'
  /** CONFIRMED recipient suppression (email_suppressions row: bounce/complaint/unsubscribe). Not an outage. */
  | 'recipient_suppressed'
  /** The suppression LOOKUP failed (database error) — the guard failed closed. A processing failure. */
  | 'suppression_lookup_failed'
  /** The recipient is not a deliverable address (synthetic client namespace). A data/config failure. */
  | 'invalid_recipient_address'
  /** Every stored NAICS code is unknown (not Census 2022) — the search can never match. Nothing is written. */
  | 'invalid_saved_naics'
  | 'state_update_failed'
  /** The STORED filters cannot be evaluated (e.g. sapBuyer saved as a boolean). Per-row; never blocks other searches. */
  | 'invalid_saved_filters'
  /**
   * The canonical Open evaluator REFUSES this search's text (names no capability/buyer/place/code, or only
   * exclusions). Reported, never run as a zero; nothing is written. The owner must refine it — a config
   * action, like invalid_saved_naics.
   */
  | 'search_needs_refinement'
  | 'unexpected_schedule_error';

/** Most per-search failures listed individually in one invocation's result (the class counts stay complete). */
export const SAVED_SEARCH_FAILED_LIST_CAP = 50;

/**
 * sendEmail's guard reason → failure class. Only a CONFIRMED suppression is recipient_suppressed; a
 * failed lookup is a database error and must stay a processing failure, never be presented as "the
 * recipient opted out". Unknown/absent reasons keep the generic class rather than guessing.
 */
export function classifySendBlock(reason: string | null | undefined): SavedSearchAlertFailureClass {
  if (!reason) return 'email_send_rejected';
  if (reason.startsWith('suppressed:')) return 'recipient_suppressed';
  if (reason === 'suppression_check_failed') return 'suppression_lookup_failed';
  if (reason === 'synthetic_client_address') return 'invalid_recipient_address';
  return 'email_send_rejected';
}

export type SavedSearchAlertDrainOutcome = 'success' | 'error' | 'partial';

export type SavedSearchAlertDrainStopReason =
  | 'drained'
  | 'time_budget'
  | 'row_ceiling'
  | 'query_failed';

export type SavedSearchAlertEvalCounts = {
  sent?: number;
  matched?: number;
  sendAttempts?: number;
  noMatches?: number;
  skippedNotDue?: number;
  skippedNoProfile?: number;
  /** Canonical engine: another execution holds this row's send lease or moved its state first (send-claim.ts). */
  skippedConcurrent?: number;
  failed?: number;
  failureClass?: SavedSearchAlertFailureClass;
  /** What failed, when the evaluator knows (e.g. the PostgREST code + message). Reported with the search id. */
  failureDetail?: string;
  /** Unknown NAICS codes stored on a search that still evaluated (it also has valid codes). Reported, never dropped. */
  invalidNaics?: string[];
  /**
   * Canonical Forecast engine only: the coverage state this evaluation measured. Tallied separately
   * from noMatches so an unavailable horizon is never reported as "checked, nothing found".
   */
  forecastCoverage?: SavedSearchForecastCoverageState;
};

export type SavedSearchForecastCoverageState =
  | 'covered' | 'partial' | 'unavailable' | 'needs_refinement' | 'baseline' | 'in_progress'
  /** Legacy engine skipped Forecast delivery for a canonically-measured search (emergency rollback). */
  | 'rollback_paused'
  /**
   * The saved filter cannot be represented on forecasts (a sub-agency SAM files below sub_tier, e.g.
   * Marine Corps — see hierarchy-sub-agency.ts). Forecast delivery is withheld rather than run with
   * the filter silently dropped (which would alert on every agency's forecasts). Open is unaffected.
   */
  | 'unsupported_filter';

export type SavedSearchAlertDueRow = {
  id: string;
  user_email: string;
  name: string;
  mode: string;
  filters: Record<string, unknown>;
  alert_frequency: string;
  last_seen_notice_ids: string[];
  total_alerts_sent: number;
  last_alerted_at: string | null;
  /** Canonical Forecast engine only (selected only when that engine runs). */
  forecast_seen_through?: string | null;
  forecast_gap_since?: Record<string, string> | null;
  forecast_pending?: unknown;
  forecast_alert_claim_until?: string | null;
  /** Open evaluator that last wrote last_seen_notice_ids (selected only once the column exists). */
  open_engine?: string | null;
};

export type SavedSearchAlertDrainResult = {
  success: boolean;
  outcome: SavedSearchAlertDrainOutcome;
  processed: number;
  matched: number;
  sendAttempts: number;
  sent: number;
  noMatches: number;
  skippedNotDue: number;
  skippedNoProfile: number;
  skippedConcurrent: number;
  failed: number;
  remaining: number | null;
  batches: number;
  stopReason: SavedSearchAlertDrainStopReason;
  failuresByClass: Partial<Record<SavedSearchAlertFailureClass, number>>;
  /**
   * WHICH searches failed, not just how many — a class count alone made a single malformed customer search
   * indistinguishable from a systemic failure. Capped at SAVED_SEARCH_FAILED_LIST_CAP; failuresByClass is complete.
   */
  failedSearches: Array<{ id: string; failureClass: SavedSearchAlertFailureClass; detail?: string }>;
  /** Searches that evaluated but carry unknown NAICS codes (mixed valid/invalid). Not failures; never hidden. */
  invalidNaicsSearches: Array<{ id: string; codes: string[] }>;
  /** Canonical Forecast engine only; empty under the legacy engine. */
  forecastCoverage: Partial<Record<SavedSearchForecastCoverageState, number>>;
  errorSummary?: string;
};

export type FetchDueSavedSearchBatch = (args: {
  limit: number;
  excludeIds: readonly string[];
  dueFrequencies: readonly SavedSearchAlertFrequency[];
}) => Promise<{
  rows: SavedSearchAlertDueRow[];
  error?: { code?: string; message?: string } | null;
}>;

export type CountRemainingDueSavedSearches = (args: {
  excludeIds: readonly string[];
  dueFrequencies: readonly SavedSearchAlertFrequency[];
}) => Promise<number | null>;

export function shouldContinueSavedSearchDrain(opts: {
  fetchedCount: number;
  processed: number;
  rowCeiling: number;
  elapsedMs: number;
  timeBudgetMs: number;
}): { continue: boolean; stopReason?: SavedSearchAlertDrainStopReason } {
  if (opts.elapsedMs >= opts.timeBudgetMs) {
    return { continue: false, stopReason: 'time_budget' };
  }
  if (opts.processed >= opts.rowCeiling) {
    return { continue: false, stopReason: 'row_ceiling' };
  }
  if (opts.fetchedCount === 0) {
    return { continue: false, stopReason: 'drained' };
  }
  return { continue: true };
}

function addCounts(
  results: SavedSearchAlertDrainResult,
  counts: SavedSearchAlertEvalCounts,
): void {
  results.sent += counts.sent ?? 0;
  results.matched += counts.matched ?? 0;
  results.sendAttempts += counts.sendAttempts ?? 0;
  results.noMatches += counts.noMatches ?? 0;
  results.skippedNotDue += counts.skippedNotDue ?? 0;
  results.skippedNoProfile += counts.skippedNoProfile ?? 0;
  results.skippedConcurrent += counts.skippedConcurrent ?? 0;
  if (counts.forecastCoverage) {
    results.forecastCoverage[counts.forecastCoverage] = (results.forecastCoverage[counts.forecastCoverage] || 0) + 1;
  }
  if (counts.failed) {
    results.failed += counts.failed;
    if (counts.failureClass) {
      results.failuresByClass[counts.failureClass] =
        (results.failuresByClass[counts.failureClass] || 0) + counts.failed;
    }
  } else if (counts.failureClass) {
    results.failed += 1;
    results.failuresByClass[counts.failureClass] =
      (results.failuresByClass[counts.failureClass] || 0) + 1;
  }
}

function summarizeDrain(results: SavedSearchAlertDrainResult): string | undefined {
  const parts = Object.entries(results.failuresByClass)
    .map(([failureClass, count]) => `${failureClass}=${count}`);
  if (results.stopReason === 'time_budget' || results.stopReason === 'row_ceiling') {
    const backlog = results.remaining === null ? 'unknown' : String(results.remaining);
    parts.push(`capacity_exhausted=1`, `backlog=${backlog}`);
  }
  return parts.length ? parts.join(',') : undefined;
}

/** Processing failures only — action-item classes stay in failuresByClass but do not red the job. */
export function processingFailureCount(
  failuresByClass: Partial<Record<SavedSearchAlertFailureClass, number>>,
): number {
  let n = 0;
  for (const [name, count] of Object.entries(failuresByClass)) {
    if (!count || ACTION_ITEM_FAILURE_CLASSES.has(name)) continue;
    n += count;
  }
  return n;
}

/**
 * Run-level failure classes: the job could not read its own work. Always a whole-job `error`.
 * Same set delivery-readiness treats as run-level (RUN_LEVEL_CLASSES).
 */
export const RUN_LEVEL_FAILURE_CLASSES: ReadonlySet<string> = new Set(['saved_search_query_failed']);

/**
 * The run's outcome, decided ONCE here so cron_job_runs and MCP delivery readiness cannot disagree
 * (Agent 4 review of #2234):
 *   - error   — a run-level failure (the due-search read failed), or EVERY evaluated search failed
 *               processing (nothing was delivered; a per-search label would understate it).
 *   - partial — some searches failed processing (attributed, per-search) while the rest were
 *               evaluated, and/or capacity ran out with searches still due.
 *   - success — every due search evaluated without a processing failure. Action items
 *               (suppressions, invalid saved NAICS) do not count against it.
 */
function resolveOutcome(results: SavedSearchAlertDrainResult): SavedSearchAlertDrainOutcome {
  if (results.stopReason === 'query_failed') return 'error';
  if (Object.keys(results.failuresByClass).some((k) => RUN_LEVEL_FAILURE_CLASSES.has(k))) return 'error';
  const processingFailed = processingFailureCount(results.failuresByClass);
  if (processingFailed > 0 && processingFailed >= results.processed) return 'error';
  const leftover = results.remaining === null || results.remaining > 0;
  const capacityStop = leftover
    && (results.stopReason === 'time_budget' || results.stopReason === 'row_ceiling');
  if (processingFailed > 0 || capacityStop) return 'partial';
  return 'success';
}

/**
 * Oldest-due drain for one daily invocation. Bounded fetches, same-invocation
 * continuation, stamp/advance only via the evaluate callback. Capacity exhaustion
 * is never reported as success.
 */
export async function runSavedSearchAlertDrain(opts: {
  dueFrequencies: readonly SavedSearchAlertFrequency[];
  fetchDueBatch: FetchDueSavedSearchBatch;
  evaluate: (row: SavedSearchAlertDueRow) => Promise<SavedSearchAlertEvalCounts>;
  countRemaining: CountRemainingDueSavedSearches;
  nowMs?: () => number;
  batchSize?: number;
  rowCeiling?: number;
  timeBudgetMs?: number;
}): Promise<SavedSearchAlertDrainResult> {
  const nowMs = opts.nowMs ?? Date.now;
  const batchSize = opts.batchSize ?? SAVED_SEARCH_ALERT_BATCH_SIZE;
  const rowCeiling = opts.rowCeiling ?? SAVED_SEARCH_ALERT_ROW_CEILING;
  const timeBudgetMs = opts.timeBudgetMs ?? SAVED_SEARCH_ALERT_TIME_BUDGET_MS;
  const startedAt = nowMs();
  const excludeIds: string[] = [];

  const results: SavedSearchAlertDrainResult = {
    success: false,
    outcome: 'error',
    processed: 0,
    matched: 0,
    sendAttempts: 0,
    sent: 0,
    noMatches: 0,
    skippedNotDue: 0,
    skippedNoProfile: 0,
    skippedConcurrent: 0,
    failed: 0,
    remaining: null,
    batches: 0,
    stopReason: 'drained',
    failuresByClass: {},
    failedSearches: [],
    invalidNaicsSearches: [],
    forecastCoverage: {},
  };

  drain: while (true) {
    const gate = shouldContinueSavedSearchDrain({
      fetchedCount: 1,
      processed: results.processed,
      rowCeiling,
      elapsedMs: nowMs() - startedAt,
      timeBudgetMs,
    });
    if (!gate.continue) {
      results.stopReason = gate.stopReason ?? 'time_budget';
      break;
    }

    const { rows, error } = await opts.fetchDueBatch({
      limit: Math.min(batchSize, rowCeiling - results.processed),
      excludeIds,
      dueFrequencies: opts.dueFrequencies,
    });

    if (error) {
      results.stopReason = 'query_failed';
      addCounts(results, { failureClass: 'saved_search_query_failed' });
      break;
    }

    const next = shouldContinueSavedSearchDrain({
      fetchedCount: rows.length,
      processed: results.processed,
      rowCeiling,
      elapsedMs: nowMs() - startedAt,
      timeBudgetMs,
    });
    if (!next.continue) {
      results.stopReason = next.stopReason ?? 'drained';
      break;
    }

    results.batches += 1;
    for (const row of rows) {
      const rowGate = shouldContinueSavedSearchDrain({
        fetchedCount: 1,
        processed: results.processed,
        rowCeiling,
        elapsedMs: nowMs() - startedAt,
        timeBudgetMs,
      });
      if (!rowGate.continue) {
        results.stopReason = rowGate.stopReason ?? 'time_budget';
        break drain;
      }

      excludeIds.push(row.id);
      results.processed += 1;
      let counts: SavedSearchAlertEvalCounts;
      try {
        counts = await opts.evaluate(row);
      } catch {
        counts = { failureClass: 'unexpected_schedule_error' };
      }
      addCounts(results, counts);
      if (counts.failureClass && results.failedSearches.length < SAVED_SEARCH_FAILED_LIST_CAP) {
        results.failedSearches.push({ id: row.id, failureClass: counts.failureClass, ...(counts.failureDetail ? { detail: counts.failureDetail } : {}) });
      }
      if (counts.invalidNaics?.length && results.invalidNaicsSearches.length < SAVED_SEARCH_FAILED_LIST_CAP) {
        results.invalidNaicsSearches.push({ id: row.id, codes: counts.invalidNaics });
      }
    }
  }

  if (results.stopReason === 'drained') {
    results.remaining = 0;
  } else {
    results.remaining = await opts.countRemaining({
      excludeIds,
      dueFrequencies: opts.dueFrequencies,
    });
  }

  results.outcome = resolveOutcome(results);
  results.success = results.outcome === 'success';
  results.errorSummary = summarizeDrain(results);
  return results;
}
