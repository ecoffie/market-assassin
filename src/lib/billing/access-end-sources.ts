/**
 * The two "is there another source?" lookups every end-of-subscription rule needs (Mindy app, FHC, Alert Pro).
 * A wrong answer here REVOKES access a customer still pays for, so each lookup errs toward finding more sources.
 */
import type Stripe from 'stripe';

/**
 * The purchases that can grant access: completed, not superseded, and owned by EXACTLY this email (case-insensitive).
 * `superseded_by` marks duplicate checkout writes (two webhooks write this table); refunded / failed rows never grant.
 * Shared with reconcileEntitlementsFromPurchases (src/lib/supabase/user-profiles.ts), which GRANTS flags.
 *
 * NEVER turn the email into a LIKE/ILIKE pattern: PostgREST treats `*` as `%`, so a profile email such as
 * `*@gmail.com` would match every Gmail buyer and inherit their access. Candidates are fetched by exact equality on
 * the spellings we know (as given and lowercased), then filtered in JS on an exact trimmed, case-insensitive match.
 *
 * Known residual: a row stored in a THIRD casing (neither the spelling passed in nor its lowercase) is not fetched.
 * Both writers in this repo store user_email lowercased and trimmed (the stripe-webhook checkout insert and
 * scripts/backfill-purchases-from-stripe.ts); 0 mixed-case rows existed when this was written (2026-11-29). If a
 * writer ever stores another casing, normalise the row, never widen this lookup into a pattern.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchActivePurchases<T = Record<string, unknown>>(supabase: any, email: string, columns: string): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const given = email.trim();
  const want = given.toLowerCase();
  if (!want) return { data: [], error: null };
  const spellings = Array.from(new Set([given, want]));
  const cols = columns.split(',').map((c) => c.trim()).includes('user_email') ? columns : `${columns}, user_email`;
  const { data, error } = await supabase
    .from('purchases')
    .select(cols)
    .in('user_email', spellings)
    .eq('status', 'completed')
    .is('superseded_by', null);
  if (error) return { data: null, error };
  const rows = ((data || []) as Array<Record<string, unknown>>)
    .filter((r) => String(r.user_email ?? '').trim().toLowerCase() === want);
  return { data: rows as T[], error: null };
}

/** Past this many Stripe customers for one person we cannot claim a complete check: treat it as a failed check. */
export const MAX_CUSTOMERS_PER_EMAIL = 100;

/**
 * Every subscription (any status) the person holds, across all their Stripe customers.
 *
 * Stripe's `customers.list({ email })` filter is CASE-SENSITIVE, and we store emails lowercased, so a customer saved
 * as "John@X.com" was invisible to a lowercased lookup and their other live subscription was missed (a wrong revoke).
 * So: always include the ended subscription's own customer, query every distinct spelling we know (as Stripe holds it
 * on the customer, and lowercased), page through all results, and throw (= check failed, access kept) past the cap.
 */
export async function listSubscriptionsForPerson(
  stripe: Pick<Stripe, 'customers' | 'subscriptions'>,
  args: { endedSub: Pick<Stripe.Subscription, 'customer'>; emails: Array<string | null | undefined> },
): Promise<Stripe.Subscription[]> {
  const ids = new Set<string>();
  const own = typeof args.endedSub.customer === 'string' ? args.endedSub.customer : args.endedSub.customer?.id;
  if (own) ids.add(own);
  const spellings = new Set<string>();
  for (const e of args.emails) {
    const t = (e || '').trim();
    if (t) { spellings.add(t); spellings.add(t.toLowerCase()); }
  }
  for (const email of spellings) {
    for await (const c of stripe.customers.list({ email, limit: 100 })) {
      ids.add(c.id);
      if (ids.size > MAX_CUSTOMERS_PER_EMAIL) {
        throw new Error(`more than ${MAX_CUSTOMERS_PER_EMAIL} Stripe customers for this person: check incomplete`);
      }
    }
  }
  const out: Stripe.Subscription[] = [];
  for (const id of ids) {
    for await (const sub of stripe.subscriptions.list({ customer: id, status: 'all', limit: 100 })) out.push(sub);
  }
  return out;
}
