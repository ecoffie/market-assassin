/**
 * Ending Mindy app access when a Mindy Pro / Team SUBSCRIPTION ends (2026-11-13).
 *
 * The gap this closes: checkout of a Mindy Pro/Team subscription (including the $0 14-day trial
 * checkout) sets access_briefings=true with no expiry plus the KV `briefings:` key, and the
 * cancellation handler only knew FHC and Alert Pro. So a cancelled trial — or any cancelled Pro
 * subscription — kept Pro forever (found on the first two trial sign-ups, Nov 12).
 *
 * Rule: when a Mindy app subscription reaches a TERMINAL status (canceled / unpaid /
 * incomplete_expired), remove Pro (and Team, for a Team subscription) — UNLESS the person still
 * has another source of Pro. Every check fails SAFE: if a check errors or a source can't be read,
 * access is KEPT and the reason is returned (a paying customer must never be locked out by a
 * lookup failure). past_due is NOT terminal: Stripe is still retrying the card.
 *
 * A trial cancelled mid-way stays `trialing` (cancel_at_period_end) until the trial ends, so
 * access lasts exactly as long as the trial they were given.
 */
import type Stripe from 'stripe';
import { ADVOCATE_REGISTRY_UNAVAILABLE } from '@/lib/mindy/advocate-accounts';

/** The Stripe product behind every Mindy app plan (Pro and Team, monthly/annual, trial links). */
export const MINDY_APP_PRODUCT = 'prod_UI5RXVGKsdywuf';

/** Team prices (monthly, old annual, new annual) — a Team sub also owns access_team. */
export const MINDY_TEAM_PRICES = new Set([
  'price_1TZxaaK5zyiZ50PBzhQJ1Pk8',
  'price_1TZxcAK5zyiZ50PBcBg0ZvoV',
  'price_1Uaz3WK5zyiZ50PBKQY8W1WX',
]);

/**
 * The ruled $99/mo Pro Member plan (2026-10-03, D6): an active one is a Mindy Pro source that ends with the
 * membership. Same two product ids as membership-reconciler.ts QUALIFYING_MEMBERSHIP_PRODUCTS.
 */
export const MEMBERSHIP_PRO_PRODUCTS = new Set(['prod_TaiXlKb350EIQs', 'prod_TMUmxKTtooTx6C']);

export function isMembershipProSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => MEMBERSHIP_PRO_PRODUCTS.has(productOf(i) || ''));
}

/**
 * OWNER DECISION 2026-12-04: membership → Pro is a GRANDFATHERING of EXISTING Federal Help Center members only.
 * A membership subscription counts only if Stripe created it BEFORE this instant. A membership started on or after
 * it (including a former member who cancels and re-subscribes: a new subscription id) gets NO Pro and NO credits.
 * Re-exported (and documented) from membership-pro.ts; defined here so this module needs no import cycle.
 */
export const MEMBERSHIP_PRO_GRANDFATHER_CUTOFF = '2026-12-04T00:00:00Z';
const GRANDFATHER_CUTOFF_SEC = Date.parse(MEMBERSHIP_PRO_GRANDFATHER_CUTOFF) / 1000;

/** 'unknown' (no readable `created`) is never a yes for a GRANT; a keep check may treat it as keep (fail safe). */
export type MembershipGrandfatherStatus = 'grandfathered' | 'new' | 'unknown';

export function membershipGrandfatherStatus(sub: { created?: number | null }): MembershipGrandfatherStatus {
  const c = sub.created;
  if (typeof c !== 'number' || !Number.isFinite(c) || c <= 0) return 'unknown';
  return c < GRANDFATHER_CUTOFF_SEC ? 'grandfathered' : 'new';
}

/**
 * A live membership that may KEEP Pro when another source ends: a membership not known to be new. A membership
 * created on/after the cutoff is never a Pro source; an unreadable `created` keeps access (fail safe, never revoke
 * on unknown).
 */
export function membershipKeepsPro(sub: Pick<Stripe.Subscription, 'items'> & { created?: number | null }): boolean {
  return isMembershipProSubscription(sub) && membershipGrandfatherStatus(sub) !== 'new';
}

const TERMINAL = new Set(['canceled', 'unpaid', 'incomplete_expired']);
const LIVE = new Set(['active', 'trialing', 'past_due']);

/** Purchases that grant Pro on their own (bundles, lifetime) — matched on product id or name. */
const LIFETIME_PRODUCT_IDS = new Set([
  'pro', 'pro-giant-bundle', 'ultimate', 'ultimate-govcon-bundle', 'complete', 'briefings_lifetime',
]);
const LIFETIME_NAME = /ultimate|giant|lifetime|founder|bundle/i;

const productOf = (item: Stripe.SubscriptionItem): string | undefined => {
  const p = item.price?.product;
  return typeof p === 'string' ? p : p?.id;
};

export function isMindyAppSubscription(sub: Pick<Stripe.Subscription, 'items'>): boolean {
  return sub.items.data.some((i) => productOf(i) === MINDY_APP_PRODUCT);
}

export function isTeamSubscription(sub: Pick<Stripe.Subscription, 'items' | 'metadata'>): boolean {
  if ((sub.metadata?.tier || '').startsWith('team')) return true;
  return sub.items.data.some((i) => MINDY_TEAM_PRICES.has(i.price?.id || '') || i.price?.unit_amount === 49900 || i.price?.unit_amount === 402700);
}

export function isTerminalStatus(status: string): boolean {
  return TERMINAL.has(status);
}

export type KeepReason =
  | 'other_live_app_subscription'
  | 'live_membership'
  | 'lifetime_purchase'
  | 'advocate'
  | 'check_failed';

export interface EndAccessDeps {
  /** Every subscription (any status) for every Stripe customer with this email. */
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
  /** Rows from the purchases table for this email. */
  listPurchases(email: string): Promise<Array<{ product_id: string | null; product_name: string | null }>>;
  /** true / false, or null when the advocate registry is unavailable (then access is KEPT: check_failed). */
  isAdvocate(email: string): boolean | null;
  revokePro(email: string): Promise<{ ok: boolean; failures: string[] }>;
  revokeTeam(email: string): Promise<{ ok: boolean; failure?: string }>;
}

export interface EndAccessResult {
  action: 'revoked' | 'kept' | 'not_applicable';
  revokedPro: boolean;
  revokedTeam: boolean;
  keep?: KeepReason;
  detail?: string;
  /** A Pro/Team revocation write failed (as opposed to a lookup failing): the caller must not acknowledge the event. */
  revokeFailed?: boolean;
}

/**
 * Decide and apply. `endedSub` is the subscription that just reached a terminal status.
 */
export async function endAppAccessIfNoOtherSource(
  email: string,
  endedSub: Stripe.Subscription,
  deps: EndAccessDeps,
): Promise<EndAccessResult> {
  const none = { revokedPro: false, revokedTeam: false };
  if (!email || !isMindyAppSubscription(endedSub) || !isTerminalStatus(endedSub.status)) {
    return { action: 'not_applicable', ...none };
  }
  const normalized = email.toLowerCase().trim();
  const advocate = deps.isAdvocate(normalized);
  if (advocate === null) return { action: 'kept', ...none, keep: 'check_failed', detail: ADVOCATE_REGISTRY_UNAVAILABLE };
  if (advocate) return { action: 'kept', ...none, keep: 'advocate' };

  let subs: Stripe.Subscription[];
  let purchases: Array<{ product_id: string | null; product_name: string | null }>;
  try {
    [subs, purchases] = await Promise.all([deps.listSubscriptionsForEmail(normalized), deps.listPurchases(normalized)]);
  } catch (err) {
    return { action: 'kept', ...none, keep: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }

  const others = subs.filter((s) => s.id !== endedSub.id && LIVE.has(s.status) && isMindyAppSubscription(s));
  // A live GRANDFATHERED $99 Pro Member plan is its own Pro source: it keeps Pro (not Team) when a Mindy sub ends.
  // A membership started on/after the cutoff is not a Pro source (owner 2026-12-04).
  const liveMembership = subs.some((s) => s.id !== endedSub.id && LIVE.has(s.status) && membershipKeepsPro(s));
  const lifetime = purchases.some((p) =>
    LIFETIME_PRODUCT_IDS.has((p.product_id || '').toLowerCase()) || LIFETIME_NAME.test(p.product_name || ''));

  const endedWasTeam = isTeamSubscription(endedSub);
  const otherTeam = others.some((s) => isTeamSubscription(s));

  // Team access goes when the Team sub ends and no other Team sub is live (Pro may still stay).
  let revokedTeam = false;
  let teamFailure: string | undefined;
  let teamFailed = false;
  if (endedWasTeam && !otherTeam) {
    const r = await deps.revokeTeam(normalized);
    revokedTeam = r.ok;
    if (!r.ok) { teamFailure = r.failure; teamFailed = true; }
  }

  const teamFlag = teamFailed ? { revokeFailed: true as const } : {};
  if (others.length > 0) {
    return { action: 'kept', revokedPro: false, revokedTeam, keep: 'other_live_app_subscription', detail: teamFailure, ...teamFlag };
  }
  if (liveMembership) {
    return { action: 'kept', revokedPro: false, revokedTeam, keep: 'live_membership', detail: teamFailure, ...teamFlag };
  }
  if (lifetime) return { action: 'kept', revokedPro: false, revokedTeam, keep: 'lifetime_purchase', detail: teamFailure, ...teamFlag };

  const r = await deps.revokePro(normalized);
  return {
    action: r.ok ? 'revoked' : 'kept',
    revokedPro: r.ok,
    revokedTeam,
    ...(r.ok ? {} : { keep: 'check_failed' as const }),
    detail: [teamFailure, ...r.failures].filter(Boolean).join('; ') || undefined,
    ...(r.ok && !teamFailed ? {} : { revokeFailed: true as const }),
  };
}
