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
 *   - keep access_hunter_pro when a COMPLETED purchase grants it (Hunter Pro, Starter or Ultimate bundle);
 *     keep access_assassin_standard when a COMPLETED purchase grants it (Market Assassin, Pro Giant or Ultimate bundle);
 *     purchases match on the structured tier / bundle / product_id the checkout writes (updateAccessFlags), not on
 *     loose name words; a refunded or failed row never keeps a flag;
 *   - keep Alert Pro (KV alertpro: + daily frequency) while the person has their own live Alert Pro subscription;
 *   - an Alert Pro subscription ending keeps Alert Pro while another Alert Pro or an FHC subscription is live
 *     (FHC membership includes Alert Pro), and also ends the Opportunity Hunter Pro it gave (ospro: +
 *     access_hunter_pro) unless a purchase or a non-checkout grant also gives it;
 *   - any lookup error keeps access (fail safe: a wrong revoke is worse than a late one); the webhook raises an
 *     ops alert for it, because Stripe will not redeliver a 200.
 */
import type Stripe from 'stripe';
import { isTerminalStatus } from './app-subscription-end';

export const FHC_PRODUCT_IDS = new Set(['prod_TaiXlKb350EIQs', 'prod_TMUmxKTtooTx6C']);
export const ALERT_PRO_PRODUCT_ID = 'prod_U9rOClXY6MFcRu';
const LIVE = new Set(['active', 'trialing', 'past_due']);

export type PurchaseRow = {
  product_id: string | null;
  product_name: string | null;
  tier?: string | null;
  bundle?: string | null;
};

/**
 * What a completed purchase grants, by the same structured keys updateAccessFlags() grants on
 * (src/lib/supabase/user-profiles.ts): tier, bundle, or the product id. Names are a last resort for legacy rows
 * with no structured key, and only on full product phrases (never a bare "hunter" or "complete").
 */
const HUNTER_TIERS = new Set(['hunter_pro']);
const HUNTER_BUNDLES = new Set(['starter', 'govcon-starter-bundle', 'ultimate', 'ultimate-govcon-bundle', 'complete']);
const HUNTER_PRODUCT_IDS = new Set(['opportunity-hunter-pro', 'govcon-starter-bundle', 'ultimate-govcon-bundle']);
const HUNTER_LEGACY_NAME = /opportunity\s+hunter\s+pro|govcon\s+starter\s+bundle|ultimate\s+govcon\s+bundle/i;
const ASSASSIN_TIERS = new Set(['assassin_standard', 'assassin_premium']);
const ASSASSIN_BUNDLES = new Set(['pro', 'pro-giant-bundle', 'ultimate', 'ultimate-govcon-bundle', 'complete']);
const ASSASSIN_PRODUCT_IDS = new Set(['market-assassin-standard', 'market-assassin-premium', 'pro-giant-bundle', 'ultimate-govcon-bundle']);
const ASSASSIN_LEGACY_NAME = /market\s+assassin|pro\s+giant\s+bundle|ultimate\s+govcon\s+bundle/i;

const norm = (v: string | null | undefined) => (v || '').toLowerCase().trim();
const hasStructuredKey = (p: PurchaseRow) => !!(norm(p.bundle) || (norm(p.tier) && norm(p.tier) !== 'unknown') || norm(p.product_id));

export function purchaseGrantsHunterPro(p: PurchaseRow): boolean {
  if (HUNTER_TIERS.has(norm(p.tier)) || HUNTER_BUNDLES.has(norm(p.bundle)) || HUNTER_PRODUCT_IDS.has(norm(p.product_id))) return true;
  return !hasStructuredKey(p) && HUNTER_LEGACY_NAME.test(p.product_name || '');
}

export function purchaseGrantsAssassinStandard(p: PurchaseRow): boolean {
  if (ASSASSIN_TIERS.has(norm(p.tier)) || ASSASSIN_BUNDLES.has(norm(p.bundle)) || ASSASSIN_PRODUCT_IDS.has(norm(p.product_id))) return true;
  return !hasStructuredKey(p) && ASSASSIN_LEGACY_NAME.test(p.product_name || '');
}

const productOf = (i: Stripe.SubscriptionItem) => (typeof i.price?.product === 'string' ? i.price.product : i.price?.product?.id);

export function isFhcSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => FHC_PRODUCT_IDS.has(productOf(i) || '') || i.price?.metadata?.tier === 'fhc_membership');
}

export function isAlertProSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => productOf(i) === ALERT_PRO_PRODUCT_ID || i.price?.metadata?.tier === 'alert_pro');
}

export interface FhcEndDeps {
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
  /** COMPLETED purchases only (status = 'completed'); refunded / failed rows must not be returned. */
  listPurchases(email: string): Promise<PurchaseRow[]>;
}

type FhcFlag = 'access_hunter_pro' | 'access_assassin_standard';

export type FhcEndPlan =
  | { action: 'not_terminal' }
  | { action: 'kept'; keep: 'other_live_fhc_subscription' | 'check_failed'; detail?: string }
  | { action: 'revoke'; revoke: FhcFlag[]; kept: FhcFlag[]; keepAlertPro: boolean };

const otherLive = (subs: Stripe.Subscription[], endedId: string, test: (s: Stripe.Subscription) => boolean) =>
  subs.some((s) => s.id !== endedId && LIVE.has(s.status) && test(s));

export async function planFhcAccessEnd(email: string, endedSub: Stripe.Subscription, deps: FhcEndDeps): Promise<FhcEndPlan> {
  if (!isTerminalStatus(endedSub.status)) return { action: 'not_terminal' };
  const e = email.toLowerCase().trim();
  let subs: Stripe.Subscription[];
  let purchases: PurchaseRow[];
  try {
    [subs, purchases] = await Promise.all([deps.listSubscriptionsForEmail(e), deps.listPurchases(e)]);
  } catch (err) {
    return { action: 'kept', keep: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  if (otherLive(subs, endedSub.id, isFhcSubscription)) return { action: 'kept', keep: 'other_live_fhc_subscription' };
  const flags = [
    ['access_hunter_pro', purchases.some(purchaseGrantsHunterPro)],
    ['access_assassin_standard', purchases.some(purchaseGrantsAssassinStandard)],
  ] as const;
  return {
    action: 'revoke',
    revoke: flags.filter(([, keep]) => !keep).map(([f]) => f),
    kept: flags.filter(([, keep]) => keep).map(([f]) => f),
    keepAlertPro: otherLive(subs, endedSub.id, isAlertProSubscription),
  };
}

export type AlertProEndPlan =
  | { action: 'not_terminal' }
  | { action: 'kept'; keep: 'other_live_alert_pro_subscription' | 'live_fhc_subscription' | 'check_failed'; detail?: string }
  | { action: 'revoke'; revokeHunterPro: boolean; hunterKeptBy?: 'purchase' | 'kv_grant' };

export interface AlertProEndDeps extends FhcEndDeps {
  /**
   * The raw `ospro:<email>` KV value. Alert Pro checkout writes the string 'true'; an access-code
   * purchase or admin grant (src/lib/access-codes.ts) writes an object. Only the subscription's own
   * 'true' is revoked with the subscription.
   */
  readHunterProKv(email: string): Promise<unknown>;
}

/**
 * Alert Pro subscription end. Checkout grants three things: KV `alertpro:`, KV `ospro:` and the
 * `access_hunter_pro` flag (Alert Pro includes Opportunity Hunter Pro). All three end with it, unless
 * another source grants them:
 *   - a live FHC (or another Alert Pro) subscription keeps everything (FHC membership includes Alert Pro);
 *   - a completed Hunter Pro purchase (or a bundle that includes it) keeps `ospro:` + `access_hunter_pro`;
 *   - an `ospro:` value written by an access-code purchase or admin grant (not the checkout's 'true') keeps them;
 *   - any lookup error keeps everything (fail safe; the webhook raises an ops alert).
 */
export async function planAlertProAccessEnd(
  email: string,
  endedSub: Stripe.Subscription,
  deps: AlertProEndDeps,
): Promise<AlertProEndPlan> {
  if (!isTerminalStatus(endedSub.status)) return { action: 'not_terminal' };
  const e = email.toLowerCase().trim();
  let subs: Stripe.Subscription[];
  let purchases: PurchaseRow[];
  let hunterKv: unknown;
  try {
    [subs, purchases, hunterKv] = await Promise.all([deps.listSubscriptionsForEmail(e), deps.listPurchases(e), deps.readHunterProKv(e)]);
  } catch (err) {
    return { action: 'kept', keep: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  if (otherLive(subs, endedSub.id, isAlertProSubscription)) return { action: 'kept', keep: 'other_live_alert_pro_subscription' };
  if (otherLive(subs, endedSub.id, isFhcSubscription)) return { action: 'kept', keep: 'live_fhc_subscription' };
  if (purchases.some(purchaseGrantsHunterPro)) return { action: 'revoke', revokeHunterPro: false, hunterKeptBy: 'purchase' };
  const subscriptionWritten = hunterKv === null || hunterKv === undefined || hunterKv === 'true' || hunterKv === true;
  if (!subscriptionWritten) return { action: 'revoke', revokeHunterPro: false, hunterKeptBy: 'kv_grant' };
  return { action: 'revoke', revokeHunterPro: true };
}
