/**
 * FHC membership / Alert Pro subscription end: when (and what) to revoke. PURE decision; the webhook applies it.
 *
 * THE BUG (ops alert 2026-11-26/27: a top active user's paid access_hunter_pro flipped to false, silently)
 * The FHC branch of the Stripe webhook ran on `customer.subscription.updated` with status `past_due` (Stripe is still
 * retrying the card) and then UNCONDITIONALLY set access_hunter_pro and access_assassin_standard to false, without
 * checking whether the person bought those products another way, and without an access_grants audit row. The Mindy
 * Pro/Team path already does this right (app-subscription-end.ts: terminal status only, other sources kept, fail safe).
 *
 * Rule here, the same shape:
 *   - revoke only on a TERMINAL status (canceled / unpaid / incomplete_expired); past_due is a no-op;
 *   - keep everything while another live FHC subscription exists for the same email;
 *   - keep access_hunter_pro when a purchase grants it (Hunter Pro, Starter or Ultimate bundle);
 *     keep access_assassin_standard when a purchase grants it (Market Assassin, Pro Giant or Ultimate bundle);
 *   - any lookup error keeps access (fail safe: a wrong revoke is worse than a late one).
 */
import type Stripe from 'stripe';
import { isTerminalStatus } from './app-subscription-end';

export const FHC_PRODUCT_IDS = new Set(['prod_TaiXlKb350EIQs', 'prod_TMUmxKTtooTx6C']);
export const ALERT_PRO_PRODUCT_ID = 'prod_U9rOClXY6MFcRu';
const LIVE = new Set(['active', 'trialing', 'past_due']);

/** Purchases that grant each flag on their own (product ids or names as the purchases ledger stores them). */
export const HUNTER_PRO_PURCHASE = /hunter|opportunity[\s_-]*hunter|starter|ultimate|complete/i;
export const ASSASSIN_STANDARD_PURCHASE = /assassin|pro[\s_-]*giant|ultimate|complete/i;

const productOf = (i: Stripe.SubscriptionItem) => (typeof i.price?.product === 'string' ? i.price.product : i.price?.product?.id);

export function isFhcSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => FHC_PRODUCT_IDS.has(productOf(i) || '') || i.price?.metadata?.tier === 'fhc_membership');
}

export function isAlertProSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => productOf(i) === ALERT_PRO_PRODUCT_ID || i.price?.metadata?.tier === 'alert_pro');
}

export interface FhcEndDeps {
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
  listPurchases(email: string): Promise<Array<{ product_id: string | null; product_name: string | null }>>;
}

export type FhcEndPlan =
  | { action: 'not_terminal' }
  | { action: 'kept'; keep: 'other_live_fhc_subscription' | 'check_failed'; detail?: string }
  | { action: 'revoke'; revoke: Array<'access_hunter_pro' | 'access_assassin_standard'>; kept: Array<'access_hunter_pro' | 'access_assassin_standard'> };

export async function planFhcAccessEnd(email: string, endedSub: Stripe.Subscription, deps: FhcEndDeps): Promise<FhcEndPlan> {
  if (!isTerminalStatus(endedSub.status)) return { action: 'not_terminal' };
  const e = email.toLowerCase().trim();
  let subs: Stripe.Subscription[];
  let purchases: Array<{ product_id: string | null; product_name: string | null }>;
  try {
    [subs, purchases] = await Promise.all([deps.listSubscriptionsForEmail(e), deps.listPurchases(e)]);
  } catch (err) {
    return { action: 'kept', keep: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  if (subs.some((s) => s.id !== endedSub.id && LIVE.has(s.status) && isFhcSubscription(s))) {
    return { action: 'kept', keep: 'other_live_fhc_subscription' };
  }
  const bought = (re: RegExp) => purchases.some((p) => re.test(p.product_id || '') || re.test(p.product_name || ''));
  const flags = [
    ['access_hunter_pro', bought(HUNTER_PRO_PURCHASE)],
    ['access_assassin_standard', bought(ASSASSIN_STANDARD_PURCHASE)],
  ] as const;
  return {
    action: 'revoke',
    revoke: flags.filter(([, keep]) => !keep).map(([f]) => f),
    kept: flags.filter(([, keep]) => keep).map(([f]) => f),
  };
}
