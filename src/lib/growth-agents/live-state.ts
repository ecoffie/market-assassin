/**
 * Live Stripe state for one customer (guardrail 2: re-fetch before any agent acts). Read-only.
 * `null` fields mean UNKNOWN, never "no".
 */
import type Stripe from 'stripe';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';

export interface LiveState {
  customer: string;
  email: string | null;
  name: string | null;
  /** Any subscription past_due or unpaid. */
  pastDue: boolean;
  /** A live (active/trialing/past_due) Mindy app subscription exists. */
  hasAppSubscription: boolean;
  /** Interval of the live Mindy app subscription, when there is one. */
  interval: string | null;
  /** Open invoice amount due, in cents (largest open invoice), when past due. */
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
  const pastDue = live.some((s) => s.status === 'past_due' || s.status === 'unpaid');
  const app = live.find((s) => isMindyAppSubscription(s));
  let amountDueCents: number | null = null;
  let currency: string | null = null;
  if (pastDue) {
    const open = await stripe.invoices.list({ customer: customerId, status: 'open', limit: 5 });
    for (const inv of open.data) {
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
