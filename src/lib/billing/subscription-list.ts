/**
 * Every live subscription a user holds, across the Stripe customers behind their signed-in
 * email AND their verified linked emails (buying with one address and signing in with another
 * is normal — see linked-emails.ts). Powers the "Your subscriptions" card on the MCP account
 * page and app Settings, so a user can see each plan they pay for (Mindy Pro/Team, an MCP
 * credits plan) and reach the cancel button for each one.
 *
 * Read-only. Cancel / change plan / card updates go through Stripe's hosted Billing Portal
 * (/api/app/billing/portal), opened on the customer that holds the subscription.
 */
import type Stripe from 'stripe';
import { listCustomerSubscriptions, MANAGEABLE_SUB_STATUSES } from '@/lib/stripe/resolve-customer';
import { subscriptionGrantForPriceId } from '@/lib/mcp/packages';
import { MCP_SUBSCRIPTION_TYPE } from '@/lib/mcp/stripe-subscription';
import { appTierForAmount } from '@/lib/mcp/app-tier-subscription';
import { hasEarlyUpgradeFlag } from '@/lib/mcp/trial-upgrade-bonus';
import { appTierItem, primaryItem, subscriptionTotalCents } from './subscription-items';
import { isMindyAppSubscription, isTeamSubscription } from './app-subscription-end';
import { teamSeatPlanForPriceId } from './team-seat-plans';
import { PRO_CREDIT_ADDONS, type AddonPlanId } from './pro-credit-addons';

export type SubscriptionKind = 'mcp' | 'app';

export interface SubscriptionRow {
  id: string;
  kind: SubscriptionKind;
  planName: string;
  status: string;
  amount: number | null;
  currency: string;
  interval: string | null;
  currentPeriodEnd: string | null;
  /** Stripe `trial_end` (ISO), or null when the subscription has no trial. Display only. */
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** The email whose Stripe customer holds this plan (the portal must open on it). */
  billedTo: string;
  /**
   * A live Pro/Team trial that can take the "Upgrade now, get the 1,000-credit upgrade bonus" offer
   * (POST /api/app/billing/trial-upgrade re-checks everything server-side).
   */
  trialUpgradeEligible: boolean;
  creditAddonIds: AddonPlanId[] | null;
  /**
   * The Mindy app tier this subscription is, or null when it is not a Mindy app subscription at all
   * (an MCP credits plan, or another product on the shared Stripe account: FHC, Academy, coaching,
   * Alert Pro). Display metadata only; `planName` is the Stripe product name ("Mindy Ai" for BOTH
   * Pro and Team), so it can never tell the tiers apart.
   */
  appTier: 'pro' | 'team' | null;
}

const LIVE = new Set<Stripe.Subscription.Status>(MANAGEABLE_SUB_STATUSES);

/** MCP credit plans are recognised by their Stripe price id, else by checkout metadata. */
export function subscriptionKind(sub: Pick<Stripe.Subscription, 'metadata' | 'items'>): SubscriptionKind {
  // Pro + credit add-on (2026-11-23): in a subscription with SEVERAL items the app plan wins, so
  // the add-on never relabels Pro as MCP. One-item subscriptions are classified exactly as before.
  if ((sub.items?.data?.length ?? 0) > 1 && appTierItem(sub)) return 'app';
  if (sub.metadata?.type === MCP_SUBSCRIPTION_TYPE) return 'mcp';
  for (const item of sub.items?.data ?? []) {
    const priceId = typeof item.price === 'string' ? item.price : item.price?.id;
    if (subscriptionGrantForPriceId(priceId)) return 'mcp';
  }
  return 'app';
}

/**
 * Same classification the server-side entitlement code uses: the Mindy app product
 * (isMindyAppSubscription), Team by isTeamSubscription (metadata tier / Team price / Team amount) or a
 * Team seat-plan price id (teamSeatPlanForPriceId), otherwise Pro. Read-only.
 */
export function appTierForSubscription(sub: Stripe.Subscription): 'pro' | 'team' | null {
  if (subscriptionKind(sub) !== 'app' || !isMindyAppSubscription(sub)) return null;
  const seatPlan = (sub.items?.data ?? []).some((i) => {
    const priceId = typeof i.price === 'string' ? i.price : i.price?.id;
    return teamSeatPlanForPriceId(priceId) !== null;
  });
  return seatPlan || isTeamSubscription(sub) ? 'team' : 'pro';
}

export function describeSubscription(
  sub: Stripe.Subscription,
  productName: string | null,
  billedTo: string,
): SubscriptionRow {
  const item = primaryItem(sub);
  const price = item && typeof item.price === 'object' ? item.price : null;
  const total = subscriptionTotalCents(sub);
  const extraItems = (sub.items?.data?.length ?? 0) - 1;
  const periodEndUnix =
    (item as unknown as { current_period_end?: number } | undefined)?.current_period_end ??
    (sub as unknown as { current_period_end?: number }).current_period_end ??
    null;
  const kind = subscriptionKind(sub);
  const lineItems = sub.items?.data;
  const priceIds = lineItems?.map((item) => typeof item.price === 'string' ? item.price : item.price?.id);
  const creditAddonIds = priceIds && !sub.items.has_more && priceIds.every(Boolean)
    ? PRO_CREDIT_ADDONS.filter((addon) => priceIds.includes(addon.monthlyPriceId) || priceIds.includes(addon.annualPriceId)).map((addon) => addon.id)
    : null;
  return {
    id: sub.id,
    kind,
    planName: (productName || price?.nickname || (kind === 'mcp' ? 'MCP credits plan' : 'Mindy subscription'))
      + (kind === 'app' && extraItems > 0 ? ' + extra credits' : ''),
    status: sub.status,
    amount: typeof total === 'number' ? total / 100 : null,
    currency: (price?.currency || 'usd').toUpperCase(),
    interval: price?.recurring?.interval || null,
    currentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000).toISOString() : null,
    trialEnd: typeof sub.trial_end === 'number' ? new Date(sub.trial_end * 1000).toISOString() : null,
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    billedTo,
    creditAddonIds,
    appTier: appTierForSubscription(sub),
    trialUpgradeEligible:
      kind === 'app'
      && sub.status === 'trialing'
      && !sub.cancel_at_period_end
      && !hasEarlyUpgradeFlag(sub.metadata)
      && appTierForAmount(price?.unit_amount ?? null) !== null,
  };
}

export async function listLiveSubscriptions(stripe: Stripe, emails: string[]): Promise<SubscriptionRow[]> {
  const rows: SubscriptionRow[] = [];
  const seen = new Set<string>();
  const productNames = new Map<string, string | null>();

  for (const email of emails) {
    const customers = await stripe.customers.list({ email, limit: 100 });
    if (customers.has_more) throw new Error('Stripe customer list incomplete');
    const subs = (await Promise.all(customers.data.map((customer) => listCustomerSubscriptions(stripe, customer.id, {
      expand: ['data.items.data.price'],
    })))).flat();
    for (const sub of subs) {
      if (!LIVE.has(sub.status) || seen.has(sub.id)) continue;
      seen.add(sub.id);
      const price = primaryItem(sub)?.price;
      const productId = price && typeof price.product === 'string' ? price.product : null;
      let name: string | null = null;
      if (productId) {
        if (!productNames.has(productId)) {
          try {
            const p = await stripe.products.retrieve(productId);
            productNames.set(productId, p.deleted ? null : p.name);
          } catch {
            productNames.set(productId, null);
          }
        }
        name = productNames.get(productId) ?? null;
      }
      rows.push(describeSubscription(sub, name, email));
    }
  }
  return rows;
}
