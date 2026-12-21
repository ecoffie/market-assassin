/**
 * Live Stripe state for one customer (guardrail 2: re-fetch before any agent acts). Read-only.
 * `null` fields mean UNKNOWN, never "no".
 */
import type Stripe from 'stripe';
import { isMindyAppSubscription, isTeamSubscription, MINDY_APP_PRODUCT, MINDY_TEAM_PRICES } from '@/lib/billing/app-subscription-end';
import { primaryItem } from '@/lib/billing/subscription-items';
import {
  MINDY_DAY_ANNUAL_PRICE_IDS,
  TEAM_SEAT_ANNUAL_PRICE_IDS,
  TEAM_SEAT_MONTHLY_PRICE_IDS,
  teamSeatPlanForPriceId,
} from '@/lib/billing/team-seat-plans';
import { listCustomerSubscriptions } from '@/lib/stripe/resolve-customer';

const ALL_MINDY_TEAM_PRICE_IDS = new Set<string>([
  ...MINDY_TEAM_PRICES,
  ...Object.values(TEAM_SEAT_MONTHLY_PRICE_IDS),
  ...Object.values(TEAM_SEAT_ANNUAL_PRICE_IDS),
  ...Object.values(MINDY_DAY_ANNUAL_PRICE_IDS),
]);

/** True for any Mindy Team price: legacy Team prices, seat-based Team prices (monthly/annual/Mindy Day), and env overrides. */
export function isMindyTeamPriceId(priceId: string | null | undefined): boolean {
  if (!priceId) return false;
  return ALL_MINDY_TEAM_PRICE_IDS.has(priceId) || teamSeatPlanForPriceId(priceId) !== null;
}

/** True when a Stripe subscription is on any Mindy Team plan (legacy, seat-based, or team metadata). */
export function isMindyTeamSubscription(sub: Pick<Stripe.Subscription, 'items' | 'metadata'>): boolean {
  if (isTeamSubscription(sub)) return true;
  return (sub.items?.data ?? []).some((i) => {
    const id = typeof i.price === 'string' ? i.price : i.price?.id;
    return isMindyTeamPriceId(id);
  });
}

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
  /** Amount due on the largest open invoice of a past-due Mindy app subscription, in cents. Null = unknown. */
  amountDueCents: number | null;
  currency: string | null;
  /** Status of the live Mindy app subscription (active, trialing, …), when there is one. */
  appStatus?: string | null;
  /** Price id and per-interval amount (cents) of the live Mindy app subscription, when there is one. */
  appPriceId?: string | null;
  appUnitAmountCents?: number | null;
  /** Recurring interval_count and item quantity of the live Mindy app subscription (1 and 1 for standard single-seat monthly). */
  appIntervalCount?: number | null;
  appQuantity?: number | null;
  /** True when the live Mindy app subscription is set to cancel at period end. */
  appCancelAtPeriodEnd?: boolean;
  /** True when the live Mindy app subscription is a Team plan (legacy or seat-based). */
  appIsTeam?: boolean;
}

const MAX_INVOICE_PAGES = 20;

/** Every open invoice of a customer, all pages. Throws past MAX_INVOICE_PAGES: a partial list is unknown. */
async function listOpenInvoices(stripe: Stripe, customerId: string): Promise<Stripe.Invoice[]> {
  const out: Stripe.Invoice[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_INVOICE_PAGES; page++) {
    const res = await stripe.invoices.list({ customer: customerId, status: 'open', limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    const batch = res.data ?? [];
    out.push(...batch);
    if (!res.has_more || batch.length === 0) return out;
    startingAfter = batch[batch.length - 1].id;
  }
  throw new Error(`open invoice list for ${customerId} exceeded ${MAX_INVOICE_PAGES} pages; refusing a partial read`);
}

export async function readLiveState(stripe: Stripe, customerId: string): Promise<LiveState> {
  // Every page: a past-due Mindy subscription on page two must never read as "not past due".
  const [customer, subs] = await Promise.all([
    stripe.customers.retrieve(customerId),
    listCustomerSubscriptions(stripe, customerId),
  ]);
  if ((customer as Stripe.DeletedCustomer).deleted) {
    return {
      customer: customerId, email: null, name: null, pastDue: false, hasAppSubscription: false, interval: null,
      amountDueCents: null, currency: null, appStatus: null, appPriceId: null, appUnitAmountCents: null,
      appIntervalCount: null, appQuantity: null, appCancelAtPeriodEnd: false, appIsTeam: false,
    };
  }
  const c = customer as Stripe.Customer;
  const live = subs.filter((s) => ['active', 'trialing', 'past_due', 'unpaid'].includes(s.status));
  // Other products share this Stripe account: only Mindy app subscriptions decide a Mindy email.
  const appSubs = live.filter((s) => isMindyAppSubscription(s));
  const dueSubs = appSubs.filter((s) => s.status === 'past_due' || s.status === 'unpaid');
  const dueSubIds = new Set(dueSubs.map((s) => s.id));
  const pastDue = dueSubs.length > 0;
  const app = appSubs[0];
  const appItem = app ? primaryItem(app) : null;
  const appPrice = appItem && typeof appItem.price === 'object' ? appItem.price : null;
  let amountDueCents: number | null = null;
  let currency: string | null = null;
  if (pastDue) {
    for (const inv of await listOpenInvoices(stripe, customerId)) {
      const subId = invoiceSubscriptionId(inv);
      // Only an invoice of a past-due Mindy app subscription: never a sibling product's (or a healthy sub's) amount.
      if (!subId || !dueSubIds.has(subId)) continue;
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
    interval: appPrice?.recurring?.interval ?? null,
    amountDueCents,
    currency,
    appStatus: app?.status ?? null,
    appPriceId: appPrice?.id ?? null,
    appUnitAmountCents: appPrice?.unit_amount ?? null,
    appIntervalCount: appPrice?.recurring?.interval_count ?? null,
    appQuantity: appItem?.quantity ?? null,
    appCancelAtPeriodEnd: app ? !!app.cancel_at_period_end : false,
    appIsTeam: app ? isMindyTeamSubscription(app) : false,
  };
}

/** Is the reason for this row still true right now? Unknown → false (do not act). */
export function stillRelevant(workflow: string, stage: string, s: LiveState): boolean {
  if (workflow === 'recovery') {
    if (stage.startsWith('dunning_')) return s.pastDue;
    if (stage === 'inactive_14d') return s.hasAppSubscription && !s.pastDue;
    return false;
  }
  if (workflow === 'expansion') {
    // A free-to-trial nudge is relevant only while the user is STILL free (no Mindy app subscription) and
    // not past due. The moment they start a trial (hasAppSubscription) the nudge is moot → the sender closes it.
    if (stage === 'free_to_trial_3viewed') return !s.hasAppSubscription && !s.pastDue;
    // Phase 3 offers: still a paying (not trialing, not canceling) single-seat Pro Monthly customer, not past due, not already on Team.
    if (stage === 'annual_offer' || stage === 'team_plan') {
      return s.hasAppSubscription && !s.pastDue && !s.appCancelAtPeriodEnd
        && s.interval === 'month' && s.appIntervalCount === 1 && s.appQuantity === 1
        && s.appStatus === 'active'
        && !!s.appPriceId && !isMindyTeamPriceId(s.appPriceId) && !s.appIsTeam;
    }
    return s.hasAppSubscription && !s.pastDue && s.interval === 'month';
  }
  return true; // content rows have no customer
}

/** Pro annual list price, cents. Must equal CHECKOUT_PRODUCTS['mindy-pro-annual'].amountCents (a unit test pins it). */
export const PRO_ANNUAL_AMOUNT_CENTS = 149000;

/**
 * The live Pro annual price (cents): an ACTIVE yearly price on the Mindy app product, not a Team price, whose amount
 * matches the Pro annual checkout. Null when Stripe has no such live price (then no savings figure is quoted).
 */
export async function proAnnualPriceCents(stripe: Stripe, expected = PRO_ANNUAL_AMOUNT_CENTS): Promise<number | null> {
  for await (const p of stripe.prices.list({ product: MINDY_APP_PRODUCT, active: true, type: 'recurring', limit: 100 })) {
    if (p.recurring?.interval !== 'year' || p.recurring?.interval_count !== 1 || isMindyTeamPriceId(p.id)) continue;
    if ((p.currency || '').toLowerCase() === 'usd' && p.unit_amount === expected) return p.unit_amount;
  }
  return null;
}
