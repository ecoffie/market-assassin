/**
 * Carry a customer's subscription stamp forward when Stripe reports a renewal or a status change.
 *
 * The stamp (live-subscription-stamp.ts) dates briefings_access = 'subscription' to the end of the current period.
 * The live webhook (/api/stripe-webhook) refreshes the stripe_subscriptions mirror on invoice.paid and
 * customer.subscription.updated, but nothing else re-wrote customer_classifications, so a dated stamp would lapse at
 * the period end even though the customer renewed. This re-applies the same rule to the customer's EXISTING row from
 * the freshly mirrored subscriptions, so each renewal moves the expiry to the new period end.
 *
 * Updates an existing row only (checkout's grantPaidBriefingClassification creates it). Never touches lifetime or
 * excluded; never downgrades (the cancel path, revoke-app-tier-on-cancel.ts, still clears access).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { applyLiveSubscriptionStamp, type StampableSubscription } from '@/lib/briefings/live-subscription-stamp';

export type RefreshStampResult =
  | { outcome: 'updated'; email: string; access: string; expiry: string | null }
  | { outcome: 'unchanged' | 'skipped'; reason: string }
  | { outcome: 'failed'; reason: string };

export async function refreshSubscriptionStamp(
  db: SupabaseClient,
  stripeCustomerId: string | null | undefined,
  now: number = Date.now(),
): Promise<RefreshStampResult> {
  if (!stripeCustomerId) return { outcome: 'skipped', reason: 'no customer id' };

  const { data: customer, error: cErr } = await db
    .from('stripe_customers').select('email').eq('id', stripeCustomerId).maybeSingle();
  if (cErr) return { outcome: 'failed', reason: `customer read: ${cErr.message}` };
  const email = String((customer as { email?: string | null } | null)?.email || '').toLowerCase().trim();
  if (!email) return { outcome: 'skipped', reason: 'customer has no email' };

  // A customer can hold several Stripe customer ids under one email; the stamp is per email.
  const { data: ids, error: iErr } = await db
    .from('stripe_customers').select('id').ilike('email', email).limit(50);
  if (iErr) return { outcome: 'failed', reason: `customer ids read: ${iErr.message}` };
  const customerIds = Array.from(new Set([stripeCustomerId, ...((ids || []) as Array<{ id: string }>).map((r) => r.id)]));

  const { data: subs, error: sErr } = await db
    .from('stripe_subscriptions').select('status, current_period_end, livemode').in('customer_id', customerIds).limit(200);
  if (sErr) return { outcome: 'failed', reason: `subscriptions read: ${sErr.message}` };

  const { data: row, error: rErr } = await db
    .from('customer_classifications').select('briefings_access, briefings_expiry').eq('email', email).maybeSingle();
  if (rErr) return { outcome: 'failed', reason: `classification read: ${rErr.message}` };
  if (!row) return { outcome: 'skipped', reason: 'no classification row' };

  const current = {
    briefingsAccess: String((row as { briefings_access?: string | null }).briefings_access || 'none'),
    briefingsExpiry: (row as { briefings_expiry?: string | null }).briefings_expiry ?? null,
  };
  const stamped = applyLiveSubscriptionStamp(current, (subs || []) as StampableSubscription[], now);
  const sameExpiry = (stamped.briefingsExpiry === null && current.briefingsExpiry === null)
    || (stamped.briefingsExpiry !== null && current.briefingsExpiry !== null
      && new Date(stamped.briefingsExpiry).getTime() === new Date(current.briefingsExpiry).getTime());
  if (stamped.briefingsAccess === current.briefingsAccess && sameExpiry) {
    return { outcome: 'unchanged', reason: 'stamp already current' };
  }

  const { error: uErr } = await db.from('customer_classifications').update({
    briefings_access: stamped.briefingsAccess,
    briefings_expiry: stamped.briefingsExpiry,
    has_active_subscription: true,
    updated_at: new Date(now).toISOString(),
  }).eq('email', email);
  if (uErr) return { outcome: 'failed', reason: `classification update: ${uErr.message}` };
  return { outcome: 'updated', email, access: stamped.briefingsAccess, expiry: stamped.briefingsExpiry };
}
