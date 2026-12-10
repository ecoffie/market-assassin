/**
 * Runtime wiring for the deferred-cancellation reconciliation (see deferred-cancellation-reconcile.ts): reads both
 * record stores, confirms each open cancellation against the right Stripe mode, and pages ops once a day while any
 * is at risk, expired or unknown. Called from the daily `sync-stripe-cache` job. Never throws: a failure to run is
 * itself a failed report.
 */
import Stripe from 'stripe';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert } from '@/lib/ops-alert-dedup';
import {
  listOpenDeferredCancellations, resolveDeferredCancellation, type DeferredMode, type DeferredStoreKv,
} from '@/lib/billing/deferred-cancellations';
import { describeBacklog, reconcileDeferredCancellations, type ReconcileReport } from '@/lib/billing/deferred-cancellation-reconcile';

export const DEFERRED_BACKLOG_ALERT_KEY = 'stripe_deferred_cancellations_backlog';

export interface RunDeps {
  kv: DeferredStoreKv;
  sb: SupabaseClient | null;
  retrieveSubscriptionStatus(mode: DeferredMode, subscriptionId: string): Promise<string | null>;
  sendOpsAlert: typeof sendOpsAlert;
  shouldSendAlert: typeof shouldSendAlert;
  nowMs: number;
  modes?: DeferredMode[];
}

function defaultDeps(): RunDeps {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    kv: kv as unknown as DeferredStoreKv,
    sb: url && key ? createClient(url, key, { auth: { persistSession: false } }) : null,
    async retrieveSubscriptionStatus(mode, subscriptionId) {
      const secret = mode === 'live' ? process.env.STRIPE_SECRET_KEY : process.env.STRIPE_TEST_SECRET_KEY;
      if (!secret) throw new Error(`no Stripe ${mode} key configured`);
      try {
        return (await new Stripe(secret).subscriptions.retrieve(subscriptionId)).status;
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode === 404) return null;
        throw e;
      }
    },
    sendOpsAlert,
    shouldSendAlert,
    nowMs: Date.now(),
  };
}

export async function runDeferredCancellationReconcile(overrides: Partial<RunDeps> = {}): Promise<ReconcileReport> {
  const deps = { ...defaultDeps(), ...overrides };
  let report: ReconcileReport;
  try {
    report = await reconcileDeferredCancellations({
      list: () => listOpenDeferredCancellations({ kv: deps.kv, sb: deps.sb }),
      retrieveSubscriptionStatus: deps.retrieveSubscriptionStatus,
      resolve: (mode, eventId) => resolveDeferredCancellation(mode, eventId, { kv: deps.kv, sb: deps.sb }),
      nowMs: deps.nowMs,
      modes: deps.modes,
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error('[deferred-cancellations] reconcile failed:', error);
    return { ok: false, listComplete: false, listError: error, open: 0, outOfScope: 0, counts: { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 }, deferrals: [] };
  }
  if (report.ok) return report;

  const lines = describeBacklog(report);
  const day = new Date(deps.nowMs).toISOString().slice(0, 10);
  // One page per UTC day, re-sent when the set of unresolved events changes.
  const print = [day, ...report.deferrals.filter((d) => d.outcome !== 'pending' && d.outcome !== 'moot').map((d) => `${d.mode}:${d.eventId}:${d.outcome}`)].sort().join('|');
  try {
    const gate = deps.sb ? await deps.shouldSendAlert(deps.sb, DEFERRED_BACKLOG_ALERT_KEY, print) : { send: true };
    if (!gate.send) return report;
    const delivery = await deps.sendOpsAlert({
      subject: `Stripe cancellations still waiting after a registry outage: ${report.counts.at_risk} at risk, ${report.counts.expired} expired, ${report.counts.unknown} unknown`,
      html: `<p>These subscription-end events were deferred (503) and no delivery has completed them. Stripe stops redelivering after about 72 hours. Reconcile each one using the Stripe deferred-cancellations runbook.</p><ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>`,
      alertKey: DEFERRED_BACKLOG_ALERT_KEY,
      ...(deps.sb ? { dedupe: { key: DEFERRED_BACKLOG_ALERT_KEY, fingerprint: print } } : {}),
    });
    if (!delivery?.ok) console.error('[deferred-cancellations] backlog alert NOT delivered:', delivery);
  } catch (e) {
    console.error('[deferred-cancellations] backlog alert failed:', e instanceof Error ? e.message : String(e));
  }
  return report;
}
