/**
 * Reconciliation of deferred Stripe cancellations (the recovery path when Stripe's ~3 day retries run out).
 *
 * The webhook defers a subscription end while the private account registry is unknown (503) and leaves one durable
 * record per event (deferred-cancellations.ts) until a later delivery completes the decision. This job runs daily
 * from `sync-stripe-cache`: it enumerates EVERY open record across both stores and confirms each outcome against
 * Stripe, so a cancellation can no longer age out with only a log line left.
 *
 *   moot      the subscription is no longer ended in Stripe: record cleared, nothing to revoke.
 *   pending   younger than AT_RISK_AFTER_HOURS: Stripe is still redelivering.
 *   at_risk   past AT_RISK_AFTER_HOURS and still open: the decision never completed and Stripe's window is closing.
 *   expired   past Stripe's retry window and still open: only a person can finish it now.
 *   unknown   Stripe could not be read: reported, never treated as resolved.
 *
 * `ok` is false (so the dispatcher records a failed run and ops is alerted) when a store could not be listed or any
 * in-scope record is at_risk, expired or unknown. An unreadable store is UNKNOWN, never "nothing open".
 *
 * Scope: the daily cron is a LIVE-mode job, so by default only `live` records gate it. A `test` record (a Stripe test
 * webhook that reached the shared stores, e.g. from a preview) is counted in `outOfScope` and left alone: it is never
 * read from Stripe, never cleared, and never fails the run or pages, so a missing STRIPE_TEST_SECRET_KEY or an aged
 * test deferral cannot turn the live job red forever. Pass `modes` to include them.
 */
import { isTerminalStatus } from '@/lib/billing/app-subscription-end';
import type { DeferredListResult, DeferredMode, OpenDeferredCancellation } from '@/lib/billing/deferred-cancellations';

export const AT_RISK_AFTER_HOURS = 24;
export const STRIPE_RETRY_WINDOW_HOURS = 72;

export type DeferredOutcome = 'moot' | 'pending' | 'at_risk' | 'expired' | 'unknown';

export interface ReconciledDeferral {
  mode: DeferredMode;
  eventId: string;
  subscriptionId: string;
  kind: string;
  store: 'kv' | 'supabase';
  ageHours: number;
  outcome: DeferredOutcome;
  detail?: string;
}

export interface ReconcileReport {
  ok: boolean;
  /** false when a store could not be read: the open list may be incomplete. */
  listComplete: boolean;
  listError?: string;
  open: number;
  /** Open records excluded from the gate by `modes` (default: test-mode records). Informational only. */
  outOfScope: number;
  counts: Record<DeferredOutcome, number>;
  deferrals: ReconciledDeferral[];
}

export interface ReconcileDeps {
  list(): Promise<DeferredListResult>;
  /** Resolves the Stripe subscription's current status; null when Stripe has no such subscription. Throws when unreadable. */
  retrieveSubscriptionStatus(mode: DeferredMode, subscriptionId: string): Promise<string | null>;
  /** Clears one record (a no-op for an already-cleared record). */
  resolve(mode: DeferredMode, eventId: string): Promise<void>;
  nowMs: number;
  /** Modes that gate this run. Defaults to live only. */
  modes?: DeferredMode[];
}

export async function reconcileDeferredCancellations(deps: ReconcileDeps): Promise<ReconcileReport> {
  const listed = await deps.list();
  const modes = deps.modes ?? ['live'];
  const inScope = listed.open.filter((r) => modes.includes(r.mode));
  const outOfScope = listed.open.length - inScope.length;
  const counts: Record<DeferredOutcome, number> = { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 };
  const deferrals: ReconciledDeferral[] = [];

  for (const rec of inScope) {
    const ageHours = Number.isFinite(rec.eventCreated) && rec.eventCreated > 0 ? Math.max(0, (deps.nowMs / 1000 - rec.eventCreated) / 3600) : Infinity;
    const base = (outcome: DeferredOutcome, detail?: string): ReconciledDeferral => ({
      mode: rec.mode, eventId: rec.eventId, subscriptionId: rec.subscriptionId, kind: rec.kind, store: rec.store,
      ageHours: Number.isFinite(ageHours) ? Math.floor(ageHours) : -1, outcome, ...(detail ? { detail } : {}),
    });
    deferrals.push(await classify(rec, ageHours, deps, base));
  }
  for (const d of deferrals) counts[d.outcome] += 1;

  const ok = listed.ok && counts.at_risk === 0 && counts.expired === 0 && counts.unknown === 0;
  return {
    ok, listComplete: listed.ok, ...(listed.ok ? {} : { listError: listed.error }), open: deferrals.length - counts.moot, outOfScope, counts, deferrals,
  };
}

async function classify(
  rec: OpenDeferredCancellation,
  ageHours: number,
  deps: ReconcileDeps,
  base: (outcome: DeferredOutcome, detail?: string) => ReconciledDeferral,
): Promise<ReconciledDeferral> {
  if (!rec.subscriptionId) return base('unknown', 'record has no subscription id');
  let status: string | null;
  try {
    status = await deps.retrieveSubscriptionStatus(rec.mode, rec.subscriptionId);
  } catch (e) {
    return base('unknown', `stripe read failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (status === null) return base('unknown', 'subscription not found in Stripe');
  if (!isTerminalStatus(status)) {
    try {
      await deps.resolve(rec.mode, rec.eventId);
    } catch (e) {
      return base('unknown', `subscription is ${status} but the record could not be cleared: ${e instanceof Error ? e.message : String(e)}`);
    }
    return base('moot', `subscription is ${status}`);
  }
  if (ageHours >= STRIPE_RETRY_WINDOW_HOURS || !Number.isFinite(ageHours)) return base('expired');
  if (ageHours >= AT_RISK_AFTER_HOURS) return base('at_risk');
  return base('pending');
}

/** Plain-text lines for the ops alert and the runbook: IDs only, never emails. */
export function describeBacklog(report: ReconcileReport): string[] {
  const lines = report.deferrals
    .filter((d) => d.outcome === 'at_risk' || d.outcome === 'expired' || d.outcome === 'unknown')
    .map((d) => `${d.mode} ${d.eventId} (${d.subscriptionId || 'no subscription id'}, ${d.kind}, ${d.ageHours < 0 ? 'age unknown' : `${d.ageHours}h`}, ${d.outcome}${d.detail ? `: ${d.detail}` : ''})`);
  if (!report.listComplete) lines.unshift(`record stores could not be fully read: ${report.listError}`);
  return lines;
}
