import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { syncChargesIncremental } from '@/lib/stripe/charge-sync';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { GET as backfillStripeGet } from '@/app/api/admin/backfill-stripe/route';
import { createInternalBackfillRequest } from '@/lib/stripe/internal-backfill-auth';
import { runDeferredCancellationReconcile } from '@/lib/billing/deferred-cancellation-reconcile-run';
import { describeBacklog } from '@/lib/billing/deferred-cancellation-reconcile';
import { repairLapsingSubscriptionStamps } from '@/lib/billing/refresh-subscription-stamp';

/**
 * GET /api/cron/sync-stripe-cache
 *
 * Refresh of the Stripe → Supabase cache that powers the $100K goal chart
 * (active subs + MRR). Uses the SUBSCRIPTIONS-FAST path: subscriptions only, no
 * per-page sleep, self-healing the customer FK inline (it upserts a minimal
 * customer row for any subscription whose customer isn't cached yet). This drops
 * the slow full-customers walk (~11 pages × 1s sleep) that was tipping the job
 * over the dispatcher's 290s budget → `last_status: timeout`. ~365 subs ≈ a few
 * seconds now.
 *
 * Charges sync here too, incrementally (src/lib/stripe/charge-sync.ts): skipping them froze
 * stripe_charges at 2026-06-11 while mrr-goal, list-purchases and classify-customers-v2 kept
 * reading it. They run under CHARGE_DEADLINE_MS so they cannot push the job back over budget.
 * Either half failing returns non-2xx, because the dispatcher only sees the status code.
 * Running out of budget while still advancing is progress, not failure: the next run continues
 * from the watermark. Running out with nothing written is a failure, or it would never recover.
 *
 * `?full=1` runs the old customers-then-subscriptions path (a periodic deep sync
 * to catch customers with no active subscription).
 *
 * RECONCILIATION ONLY for stripe_subscriptions: the webhook and pooled-org provisioning
 * mirror a subscription immediately (src/lib/stripe/subscription-mirror.ts). A new pooled
 * subscription must never depend on this daily run to become usable.
 *
 * Calls /api/admin/backfill-stripe in-process (never an outbound HTTP fetch using the request's
 * Host header or placing ADMIN_PASSWORD in a URL query string). Fired by the dispatcher
 * (cron_jobs row) — never a vercel.json cron.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Measured from the start of the request; the dispatcher's budget is ~290s. */
const CHARGE_DEADLINE_MS = 200_000;

function matchesSecret(candidate: string | null | undefined, expected: string | undefined): boolean {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function runInternalBackfill(type: 'customers' | 'subscriptions' | 'subscriptions-fast'): Promise<Response> {
  return backfillStripeGet(createInternalBackfillRequest(type));
}

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  // Accept the dispatcher's cron secret OR an explicit admin password (header or legacy query, constant-time, non-empty).
  const authed =
    hasValidCronSecret(request) ||
    matchesSecret(request.headers.get('x-admin-password'), process.env.ADMIN_PASSWORD) ||
    matchesSecret(request.nextUrl.searchParams.get('password'), process.env.ADMIN_PASSWORD);
  if (!authed) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const full = request.nextUrl.searchParams.get('full') === '1';
  const results: Record<string, unknown> = {};

  if (full) {
    // Deep sync: customers first (satisfies the FK), then subscriptions. Slower;
    // run occasionally to capture customers without an active subscription.
    const fullFailures: string[] = [];
    try {
      const cRes = await runInternalBackfill('customers');
      const j = await cRes.json();
      results.customers = j?.stats?.customers ?? { error: cRes.status };
      if (!cRes.ok || j?.success === false || j?.totalErrors) {
        const detail = j?.totalErrors ? `${j.totalErrors} errors` : (typeof j?.error === 'string' && j.error ? j.error : `HTTP ${cRes.status}`);
        fullFailures.push(`customers: ${detail}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'failed';
      results.customers = { error: message };
      fullFailures.push(`customers: ${message}`);
    }
    try {
      const sRes = await runInternalBackfill('subscriptions');
      const j = await sRes.json();
      results.subscriptions = j?.stats?.subscriptions ?? { error: sRes.status };
      if (!sRes.ok || j?.success === false || j?.totalErrors) {
        const detail = j?.totalErrors ? `${j.totalErrors} errors` : (typeof j?.error === 'string' && j.error ? j.error : `HTTP ${sRes.status}`);
        fullFailures.push(`subscriptions: ${detail}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'failed';
      results.subscriptions = { error: message };
      fullFailures.push(`subscriptions: ${message}`);
    }
    return NextResponse.json(
      { success: fullFailures.length === 0, mode: 'full', synced: results, ...(fullFailures.length ? { failures: fullFailures } : {}) },
      { status: fullFailures.length ? 500 : 200 },
    );
  }

  // Default fast path: subscriptions (FK self-healed inline, no sleeps), then charges.
  const failures: string[] = [];
  try {
    const sRes = await runInternalBackfill('subscriptions-fast');
    const j = await sRes.json();
    results.subscriptions = j?.stats?.subscriptions ?? { error: sRes.status };
    if (j?.totalErrors) results.errors = j.errors;
    if (!sRes.ok || j?.success === false || j?.totalErrors) {
      const detail = j?.totalErrors ? `${j.totalErrors} errors` : (typeof j?.error === 'string' && j.error ? j.error : `HTTP ${sRes.status}`);
      failures.push(`subscriptions: ${detail}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed';
    results.subscriptions = { error: message };
    failures.push(`subscriptions: ${message}`);
  }

  // Briefings stamps: re-apply the live-subscription stamp for rows lapsing soon or recently lapsed, from the mirror
  // just synced, so a renewal whose webhook refresh failed is healed within a day (refresh-subscription-stamp.ts).
  try {
    const repair = await repairLapsingSubscriptionStamps();
    results.briefingsStamps = repair;
    if (!repair.complete) failures.push(`briefings_stamps: ${repair.error ?? `${repair.failed} refresh failures`}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'failed';
    results.briefingsStamps = { error: message };
    failures.push(`briefings_stamps: ${message}`);
  }

  // Off unless STRIPE_CHARGE_SYNC_ENABLED is exactly 'true': the first run backfills months of
  // charges, so a merge or deploy alone must never start it.
  if (process.env.STRIPE_CHARGE_SYNC_ENABLED === 'true') {
    // Runs even when subscriptions failed: the two are independent.
    const charges = await syncChargesIncremental({ deadlineMs: startedAt + CHARGE_DEADLINE_MS });
    results.charges = charges;
    if (!charges.ok) {
      failures.push(`charges: ${charges.error ?? charges.reason}`);
    } else if (!charges.complete && charges.upserted === 0) {
      failures.push(`charges: ${charges.reason} with no progress`);
    }
  } else {
    results.charges = { skipped: 'charge_sync_disabled' };
  }

  // Stripe cancellations deferred by the private account registry: every open LIVE record is confirmed against Stripe
  // (this is a live-mode job; test-mode records are counted, never gated).
  // Independent of the syncs above; a store that cannot be read, or a record past 24h with its decision still open,
  // is a failed run (unknown is never "nothing open").
  const deferred = await runDeferredCancellationReconcile();
  results.deferredCancellations = { open: deferred.open, outOfScope: deferred.outOfScope, counts: deferred.counts, listComplete: deferred.listComplete };
  if (!deferred.ok) failures.push(`deferred_cancellations: ${describeBacklog(deferred).join('; ') || 'reconcile failed'}`);

  return NextResponse.json(
    { success: failures.length === 0, mode: 'fast', synced: results, ...(failures.length ? { failures } : {}) },
    { status: failures.length ? 500 : 200 },
  );
}
