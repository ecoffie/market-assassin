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
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { ciEmailPattern } from '@/lib/email-ci-pattern';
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
  return refreshSubscriptionStampForEmail(db, email, now, [stripeCustomerId]);
}

/** Same rule, keyed by the classification's email (every Stripe customer id under that email is read). */
export async function refreshSubscriptionStampForEmail(
  db: SupabaseClient,
  emailIn: string,
  now: number = Date.now(),
  knownCustomerIds: string[] = [],
): Promise<RefreshStampResult> {
  const email = String(emailIn || '').toLowerCase().trim();
  if (!email) return { outcome: 'skipped', reason: 'empty email' };
  // A customer can hold several Stripe customer ids under one email; the stamp is per email.
  // `_` and `%` are LIKE wildcards: escape them, then keep only exact (case-insensitive) matches, so another
  // customer's subscription can never grant or extend this account.
  const pattern = ciEmailPattern(email);
  if (pattern === null) return { outcome: 'skipped', reason: 'email cannot be matched exactly' };
  const { data: ids, error: iErr } = await db
    .from('stripe_customers').select('id, email').ilike('email', pattern).limit(50);
  if (iErr) return { outcome: 'failed', reason: `customer ids read: ${iErr.message}` };
  const exact = ((ids || []) as Array<{ id: string; email?: string | null }>)
    .filter((r) => String(r.email ?? '').toLowerCase().trim() === email)
    .map((r) => r.id);
  const customerIds = Array.from(new Set([...knownCustomerIds, ...exact]));
  if (customerIds.length === 0) return { outcome: 'skipped', reason: 'no Stripe customer for email' };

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

/**
 * Daily repair (sync-stripe-cache): re-apply the stamp for every 'subscription' row that expires within
 * `aheadDays` or lapsed within `behindDays`, from the freshly synced mirror. A renewal whose webhook refresh failed
 * or never arrived is healed within a day instead of lapsing until someone re-runs classification.
 * `complete` is false when the candidate read failed or any refresh failed (unknown is never "nothing to repair").
 */
export async function repairLapsingSubscriptionStamps(
  dbIn?: SupabaseClient,
  now: number = Date.now(),
  opts: { aheadDays?: number; behindDays?: number; limit?: number } = {},
): Promise<{ complete: boolean; candidates: number; updated: number; failed: number; error?: string }> {
  const db = dbIn ?? createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } },
  );
  const day = 86_400_000;
  const from = new Date(now - (opts.behindDays ?? 40) * day).toISOString();
  const to = new Date(now + (opts.aheadDays ?? 3) * day).toISOString();
  const { data, error } = await db
    .from('customer_classifications')
    .select('email')
    .eq('briefings_access', 'subscription')
    .gte('briefings_expiry', from)
    .lte('briefings_expiry', to)
    .limit(opts.limit ?? 1000);
  if (error) return { complete: false, candidates: 0, updated: 0, failed: 0, error: error.message };
  const emails = ((data || []) as Array<{ email: string | null }>).map((r) => r.email).filter(Boolean) as string[];
  let updated = 0;
  let failed = 0;
  for (const email of emails) {
    const r = await refreshSubscriptionStampForEmail(db, email, now);
    if (r.outcome === 'updated') updated++;
    else if (r.outcome === 'failed') failed++;
  }
  const capped = emails.length >= (opts.limit ?? 1000);
  return { complete: failed === 0 && !capped, candidates: emails.length, updated, failed, ...(capped ? { error: 'candidate list hit its limit' } : {}) };
}
