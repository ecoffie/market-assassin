/**
 * Live Stripe state for one customer (guardrail 2: re-fetch before any agent acts). Read-only.
 * `null` fields mean UNKNOWN, never "no".
 */
import type Stripe from 'stripe';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';

const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === 'string' ? v : v?.id ?? null);

/** Pure: the subscription id on an invoice, in both the pre-2025-03 shape (`subscription`) and the newer
 *  `parent.subscription_details.subscription` shape — the API version decides which arrives. */
export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const inv = invoice as unknown as {
    subscription?: string | { id: string } | null;
    parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  };
  return idOf(inv.subscription ?? null) ?? idOf(inv.parent?.subscription_details?.subscription ?? null);
}

export interface LiveState {
  customer: string;
  email: string | null;
  name: string | null;
  /** A Mindy app subscription is past_due or unpaid. Other products on this Stripe account do not count. */
  pastDue: boolean;
  /** A live (active/trialing/past_due) Mindy app subscription exists. */
  hasAppSubscription: boolean;
  /** Interval of the live Mindy app subscription, when there is one. */
  interval: string | null;
  /** Amount due on the largest open invoice of a Mindy app subscription, in cents, when past due. */
  amountDueCents: number | null;
  currency: string | null;
}

export async function readLiveState(stripe: Stripe, customerId: string): Promise<LiveState> {
  const [customer, subs] = await Promise.all([
    stripe.customers.retrieve(customerId),
    stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20 }),
  ]);
  if ((customer as Stripe.DeletedCustomer).deleted) {
    return { customer: customerId, email: null, name: null, pastDue: false, hasAppSubscription: false, interval: null, amountDueCents: null, currency: null };
  }
  const c = customer as Stripe.Customer;
  const live = subs.data.filter((s) => ['active', 'trialing', 'past_due', 'unpaid'].includes(s.status));
  // Other products share this Stripe account: only Mindy app subscriptions decide a Mindy email.
  const appSubs = live.filter((s) => isMindyAppSubscription(s));
  const appSubIds = new Set(appSubs.map((s) => s.id));
  const pastDue = appSubs.some((s) => s.status === 'past_due' || s.status === 'unpaid');
  const app = appSubs[0];
  let amountDueCents: number | null = null;
  let currency: string | null = null;
  if (pastDue) {
    const open = await stripe.invoices.list({ customer: customerId, status: 'open', limit: 20 });
    for (const inv of open.data) {
      const subId = invoiceSubscriptionId(inv);
      if (!subId || !appSubIds.has(subId)) continue; // another product's invoice: never quote its amount
      if (amountDueCents === null || inv.amount_due > amountDueCents) {
        amountDueCents = inv.amount_due;
        currency = inv.currency;
      }
    }
  }
  return {
    customer: customerId,
    email: c.email ? c.email.toLowerCase() : null,
    name: c.name ?? null,
    pastDue,
    hasAppSubscription: !!app,
    interval: app?.items.data[0]?.price?.recurring?.interval ?? null,
    amountDueCents,
    currency,
  };
}

/** Is the reason for this row still true right now? Unknown → false (do not act). */
export function stillRelevant(workflow: string, stage: string, s: LiveState): boolean {
  if (workflow === 'recovery') {
    if (stage.startsWith('dunning_')) return s.pastDue;
    if (stage === 'inactive_14d') return s.hasAppSubscription && !s.pastDue;
    return false;
  }
  if (workflow === 'expansion') return s.hasAppSubscription && !s.pastDue && s.interval === 'month';
  return true; // content rows have no customer
}
