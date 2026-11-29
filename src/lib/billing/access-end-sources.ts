/**
 * The two "is there another source?" lookups every end-of-subscription rule needs (Mindy app, FHC, Alert Pro).
 * A wrong answer here REVOKES access a customer still pays for, so each lookup errs toward finding more sources.
 */
import type Stripe from 'stripe';

/**
 * The purchases that can grant access: completed and not superseded. `superseded_by` marks duplicate checkout writes
 * (two webhooks write this table), and refunded / failed rows never grant. The same filter as
 * reconcileEntitlementsFromPurchases (src/lib/supabase/user-profiles.ts), which uses this builder too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function activePurchasesQuery(supabase: any, email: string, columns: string) {
  return supabase
    .from('purchases')
    .select(columns)
    // Case-insensitive EXACT match (LIKE wildcards escaped): legacy writers did not all lowercase user_email, and a
    // missed row here means a wrong revoke. The checkout webhook lowercases; a backfill script did not always.
    .ilike('user_email', escapeLikePattern(email.trim()))
    .eq('status', 'completed')
    .is('superseded_by', null);
}

/** Escape LIKE/ILIKE metacharacters so the pattern matches the literal string only. */
export function escapeLikePattern(v: string): string {
  return v.replace(/[\\%_]/g, (c) => `\\${c}`);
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
