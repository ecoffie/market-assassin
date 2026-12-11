/**
 * Stripe → Supabase subscription mirror, one subscription at a time.
 *
 * WHY THIS EXISTS: `resolvePayer` decides whether a pooled team may spend by reading
 * `stripe_subscriptions` (unknown state charges nothing). The mirror was written ONLY by
 * the daily `sync-stripe-cache` job (05:00 UTC) — the real-time writer lives on a Stripe
 * endpoint that is disabled — so a newly created pooled subscription was unusable for up
 * to a day. Found by the internal billing canary (2026-09-30), whose row had to be
 * written by hand.
 *
 * Now the paths that learn about a subscription call `mirrorSubscription` directly:
 * the Stripe webhook (invoice.paid, customer.subscription.updated/deleted) and pooled-org
 * provisioning. The daily job remains, as RECONCILIATION only.
 *
 * It always RE-READS the subscription from Stripe (the source of truth) instead of
 * trusting an event payload, so out-of-order or replayed events converge on the current
 * state, and the upsert on `id` makes every call idempotent.
 */
import type Stripe from 'stripe';
import { getStripe } from '@/lib/stripe';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { primaryItem } from '@/lib/billing/subscription-items';

const iso = (t?: number | null) => (t ? new Date(t * 1000).toISOString() : null);

/** A `stripe_subscriptions` row. Period dates fall back to the first item (newer Stripe API versions moved them there). */
export function subscriptionMirrorRow(sub: Stripe.Subscription): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = sub as any;
  // Pro + credit add-on (2026-11-23): mirror the Pro/Team item as "the plan".
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const item = primaryItem(s) as any;
  const plan = item?.plan ?? item?.price;
  return {
    id: s.id,
    customer_id: typeof s.customer === 'string' ? s.customer : s.customer?.id,
    status: s.status,
    current_period_start: iso(s.current_period_start ?? item?.current_period_start),
    current_period_end: iso(s.current_period_end ?? item?.current_period_end),
    cancel_at_period_end: s.cancel_at_period_end,
    canceled_at: iso(s.canceled_at),
    ended_at: iso(s.ended_at),
    trial_start: iso(s.trial_start),
    trial_end: iso(s.trial_end),
    metadata: s.metadata || {},
    created_at: iso(s.created),
    livemode: s.livemode,
    plan_id: plan?.id ?? null,
    plan_amount: plan?.amount ?? plan?.unit_amount ?? null,
    plan_interval: plan?.interval ?? plan?.recurring?.interval ?? null,
    plan_interval_count: plan?.interval_count ?? plan?.recurring?.interval_count ?? null,
  };
}

/** The minimal `stripe_customers` row that satisfies the mirror's foreign key. */
export function customerMirrorRow(customer: Stripe.Customer | Stripe.DeletedCustomer | string): Record<string, unknown> {
  if (typeof customer === 'string') {
    return { id: customer, email: '', metadata: {}, created_at: new Date().toISOString(), livemode: true, deleted: false };
  }
  if ('deleted' in customer && customer.deleted) {
    return { id: customer.id, email: '', metadata: {}, created_at: new Date().toISOString(), livemode: true, deleted: true };
  }
  const c = customer as Stripe.Customer;
  return {
    id: c.id, email: c.email || '', name: c.name ?? null, phone: c.phone ?? null, metadata: c.metadata || {},
    created_at: iso(c.created) ?? new Date().toISOString(), livemode: c.livemode, deleted: false,
  };
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeRecoverableEmail(email: string | null | undefined): string | null {
  const e = (email || '').trim().toLowerCase();
  return e && EMAIL_SHAPE.test(e) ? e : null;
}

const MAX_CAS_ATTEMPTS = 3;

export type RecoveredContactSource =
  | 'latest_invoice'
  | 'charge_billing_details'
  | 'charge_receipt_email';

async function updateBlankCustomerMetadataCas(
  db: { from: (t: string) => any }, // eslint-disable-line @typescript-eslint/no-explicit-any
  customerId: string,
  opts: {
    metaPatch: Record<string, unknown>;
    skipIfMetaKey?: string;
  },
): Promise<{ updated: boolean; error?: string }> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    let existingMeta: Record<string, unknown> = {};
    let casMetaSnapshot: unknown = undefined;
    let hasSelect = false;

    const table = db.from('stripe_customers');
    if (typeof table.select === 'function') {
      hasSelect = true;
      const { data: existing, error: readErr } = await table
        .select('email, metadata')
        .eq('id', customerId)
        .maybeSingle();
      if (readErr) return { updated: false, error: readErr.message };
      if (!existing || existing.email !== '') return { updated: false };
      casMetaSnapshot = existing.metadata;
      if (existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)) {
        existingMeta = existing.metadata as Record<string, unknown>;
      }
      if (opts.skipIfMetaKey && existingMeta[opts.skipIfMetaKey]) {
        return { updated: false };
      }
    }

    // Never populate canonical stripe_customers.email from unverified invoice/charge recovery:
    // paid-status.ts:396 joins canonical email for entitlements (#2526).
    const patch: Record<string, unknown> = {
      metadata: { ...existingMeta, ...opts.metaPatch },
      updated_at: new Date().toISOString(),
    };

    let q = db.from('stripe_customers')
      .update(patch, { count: 'exact' })
      .eq('id', customerId)
      .eq('email', '');
    if (hasSelect) {
      if (casMetaSnapshot === null) {
        if (typeof q.is === 'function') q = q.is('metadata', null);
      } else if (casMetaSnapshot !== undefined) {
        // PostgREST interpolates object values as "[object Object]", which PostgreSQL rejects as
        // invalid JSONB. Always serialize the JSONB snapshot explicitly (#2526).
        q = q.eq('metadata', JSON.stringify(casMetaSnapshot));
      }
    }

    const { count, error } = await q;
    if (error) return { updated: false, error: error.message };
    if (count == null) return { updated: false, error: 'update count unknown' }; // unknown is not "updated"
    if (count > 0) return { updated: true };
    if (!hasSelect) return { updated: false };
    // count === 0: concurrent writer updated email or metadata between select and update — retry on fresh snapshot.
  }

  return { updated: false, error: 'concurrent metadata update conflict' };
}

/**
 * A DELETED Stripe customer has no email left on the customer object, so the mirror used to keep its row
 * with no contact trail at all — leaving cancellations unlinkable in reporting (36 of 65 unlinkable,
 * Agent 4 2026-11-27).
 *
 * Archived invoice addresses (`invoice.customer_email`) AND charge-level addresses (`billing_details.email`
 * / `receipt_email`) can belong to a third party or an address that now belongs to a DIFFERENT Mindy
 * account, so ALL unverified recovery is written ONLY to reporting-only metadata
 * (`metadata.recovered_contact_email`, `metadata.recovered_contact_source`). Canonical
 * `stripe_customers.email` is intentionally left blank (`''`) so entitlement lookups
 * (`src/lib/entitlements/paid-status.ts:396`) never attribute a deleted customer's historical charges or
 * subscriptions to the wrong Mindy account (#2526).
 *
 * Uses a compare-and-set predicate on the observed metadata snapshot with retry so a concurrent metadata
 * writer is never clobbered.
 */
export async function recordRecoveredContactEmail(
  db: { from: (t: string) => any }, // eslint-disable-line @typescript-eslint/no-explicit-any
  customerId: string,
  email: string | null | undefined,
  source: RecoveredContactSource,
): Promise<{ recorded: boolean; error?: string }> {
  const e = normalizeRecoverableEmail(email);
  if (!customerId || !e) return { recorded: false };
  const res = await updateBlankCustomerMetadataCas(db, customerId, {
    metaPatch: { recovered_contact_email: e, recovered_contact_source: source },
    skipIfMetaKey: 'recovered_contact_email',
  });
  return res.error ? { recorded: false, error: res.error } : { recorded: res.updated };
}

/**
 * Compatibility wrapper for reporting-only blank-customer contact recovery. Writes ONLY to
 * reporting metadata (`metadata.recovered_contact_email`, `metadata.recovered_contact_source`)
 * and never mutates canonical `stripe_customers.email` (#2526).
 */
export async function fillBlankCustomerEmail(
  db: { from: (t: string) => any }, // eslint-disable-line @typescript-eslint/no-explicit-any
  customerId: string,
  email: string | null | undefined,
  source: RecoveredContactSource,
): Promise<{ filled: boolean; error?: string }> {
  const res = await recordRecoveredContactEmail(db, customerId, email, source);
  return res.error ? { filled: false, error: res.error } : { filled: res.recorded };
}

export type MirrorResult =
  | { ok: true; subscriptionId: string; status: string }
  | { ok: false; subscriptionId: string; skipped?: 'test_mode'; error?: string };

/**
 * Re-read one subscription from Stripe and upsert its customer + subscription rows.
 * Never throws: callers on payment paths log the failure and carry on (the daily
 * reconciliation still catches it). The failure is RETURNED, never swallowed.
 */
export async function mirrorSubscription(subscriptionId: string): Promise<MirrorResult> {
  try {
    const sub = await getStripe().subscriptions.retrieve(subscriptionId, { expand: ['customer', 'latest_invoice'] });
    // The mirror holds live data only (same rule as the daily sync).
    if (sub.livemode === false) return { ok: false, subscriptionId, skipped: 'test_mode' };
    const db = getWriteClient();
    // A full customer object refreshes the row; a bare id or deleted customer only fills
    // the foreign key and never overwrites an existing row's email with ''.
    const full = typeof sub.customer === 'object' && !('deleted' in sub.customer && sub.customer.deleted);
    const { error: cErr } = await db
      .from('stripe_customers')
      .upsert(customerMirrorRow(sub.customer), { onConflict: 'id', ignoreDuplicates: !full });
    if (cErr) return { ok: false, subscriptionId, error: `customer mirror failed: ${cErr.message}` };
    if (!full) {
      // Deleted (or bare) customer: record the latest invoice email in reporting-only metadata
      // (leaving canonical stripe_customers.email blank so paid-status.ts:396 never misattributes
      // historical entitlements to another Mindy account, #2526).
      const inv = typeof sub.latest_invoice === 'object' && sub.latest_invoice ? sub.latest_invoice : null;
      const custId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const recorded = await recordRecoveredContactEmail(db, custId, inv?.customer_email, 'latest_invoice');
      if (recorded.error) console.error('[subscription-mirror] blank customer contact email record failed (non-fatal):', recorded.error);
    }
    const { error: sErr } = await db.from('stripe_subscriptions').upsert(subscriptionMirrorRow(sub), { onConflict: 'id' });
    if (sErr) return { ok: false, subscriptionId, error: `subscription mirror failed: ${sErr.message}` };
    return { ok: true, subscriptionId, status: sub.status };
  } catch (e) {
    return { ok: false, subscriptionId, error: (e as Error).message || 'stripe retrieve failed' };
  }
}
