/**
 * $99 Pro Member plan → Mindy Pro, and back (2026-11-30).
 *
 * Ruling D6 (2026-10-03, tasks/entitlement-r2-shadow-report-2026-10-04.md): an ACTIVE qualifying $99 membership
 * is a Mindy Pro source that ENDS when the membership ends. Until now it was only observed (shadow); members had
 * to be granted Pro by hand, and a hand grant never ended. This wires it into the Stripe webhook:
 *
 * OWNER DECISION 2026-12-04: grandfathered members get the FULL Pro package, exactly like a $149 Mindy Pro
 * subscriber: app access PLUS the monthly MCP credit allowance PLUS the normal Pro welcome email. Pro still ends
 * when the membership ends. (This replaces the earlier "app only, no MCP credits, no welcome email" scope.)
 * OWNER CORRECTION 2026-12-04: ONLY existing members are grandfathered: a membership subscription created before
 * MEMBERSHIP_PRO_GRANDFATHER_CUTOFF. Every grant below (Pro, welcome, credits, cron, backfill) requires it; a
 * membership created on/after the cutoff (a re-subscribe included) gets nothing, and is not a Pro source in the
 * keep checks either. An unreadable `created` never grants (the webhook alerts ops).
 *
 *   GRANT  on every paid membership invoice (first and renewals) while the membership is active/trialing (a late or
 *          replayed invoice for an ended membership never grants): if the person does not already have Pro, grant it
 *          through the same path as a staff grant, with actor MEMBERSHIP_GRANT_ACTOR, and send the normal Pro
 *          welcome (sendMarketIntelligenceWelcomeEmail, via applyMemberGrant) ONCE: only on this below-Pro → Pro
 *          grant, and only if this subscription's welcome claim (membershipWelcomeKey) is new.
 *          Someone who already has Pro is left exactly as they are (their grant stays whoever made it; no email).
 *   CREDITS on the same paid invoice, independent of the Pro state (exactly as a $149 subscriber's invoice):
 *          planMembershipProCredits here, then handleMembershipProInvoice (src/lib/mcp/app-tier-subscription.ts),
 *          which grants PRO_MONTHLY_CREDITS on the $149 path's own key `pro:<email>:<YYYY-MM>`. The daily
 *          grant-mcp-pro-credits cron also counts an active membership as a Pro subscriber, on the same key.
 *   REVOKE when a membership subscription reaches a TERMINAL status, only if ALL hold:
 *          - no other live membership or Mindy app subscription for the email,
 *          - no lifetime purchase, not an advocate account,
 *          - the most recent Pro OR Team grant on record is this link's Pro grant (so a comp, ambassador, staff or
 *            later Team grant made by a person is never taken away by a membership ending).
 *          Any lookup error keeps access (fail safe). Credits are handled exactly as when a $149 subscription
 *          ends: the balance is left as it is, and no further monthly allowance is granted (the cron only counts
 *          active subscriptions, and an ended subscription sends no more invoices).
 */
import type Stripe from 'stripe';
import { ADVOCATE_REGISTRY_UNAVAILABLE } from '@/lib/mindy/advocate-accounts';
import {
  MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, isMembershipProSubscription, isMindyAppSubscription, isTerminalStatus, membershipGrandfatherStatus,
  membershipKeepsPro, type MembershipGrandfatherStatus,
} from './app-subscription-end';

/**
 * OWNER CORRECTION 2026-12-04: this is ONLY a grandfathering of EXISTING Federal Help Center ($99 Pro Member plan)
 * members. A membership subscription is grandfathered only if Stripe created it BEFORE this cutoff. Anyone who starts
 * a $99 membership on or after it gets NO Pro, NO credits and NO welcome; that includes a former member who cancels
 * and re-subscribes (a new subscription id is a new subscription). An unreadable `created` never grants.
 * (Defined in app-subscription-end.ts to avoid an import cycle; this is the documented home.)
 */
export { MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, membershipGrandfatherStatus, membershipKeepsPro, type MembershipGrandfatherStatus };

export const MEMBERSHIP_GRANT_ACTOR = 'membership@stripe-webhook';

/** One Pro welcome per membership subscription (KV claim, same NX pattern as the trial onboarding emails). */
export const membershipWelcomeKey = (subscriptionId: string) => `membership-pro-welcome:${subscriptionId}`;

/**
 * Claim this subscription's Pro welcome. true = send it. A repeat (a replayed or concurrent invoice) gets false.
 * A failed claim sends anyway, like sendTrialStepEmail: the grant decision already required a below-Pro read.
 */
export async function claimMembershipWelcome(
  subscriptionId: string,
  setNx: (key: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    return (await setNx(membershipWelcomeKey(subscriptionId))) === 'OK';
  } catch (err) {
    console.warn('[membership-pro] welcome claim failed; sending anyway', err);
    return true;
  }
}

const LIVE = new Set(['active', 'trialing', 'past_due']);
const LIFETIME_PRODUCT_IDS = new Set(['pro', 'pro-giant-bundle', 'ultimate', 'ultimate-govcon-bundle', 'complete', 'briefings_lifetime']);
const LIFETIME_NAME = /ultimate|giant|lifetime|founder|bundle/i;

export type GrantDecision =
  | { action: 'grant' }
  | { action: 'skip'; reason: 'already_pro' | 'status_unknown' | 'no_email' | 'not_membership' | 'not_grandfathered' | 'grandfather_unknown' | 'not_paid' | 'sub_not_live' };

/** Membership subscription statuses that may GRANT Pro. past_due grants nothing new (D6); a recovered payment arrives as active. */
const GRANT_STATUSES = new Set(['active', 'trialing']);

/**
 * Current Pro state. 'unknown' is NOT 'below_pro' (review on #2881): a failed or missing read must never grant, or a
 * comp / ambassador / staff Pro would be re-stamped as membership-granted and later removed when the membership ends.
 */
export type ProState = 'pro' | 'below_pro' | 'unknown';

export interface ProStateReaders {
  /** user_profiles flags; throw (or return 'error') when the read fails. null = no profile row. */
  readProfile(email: string): Promise<{ access_briefings?: boolean | null; access_team?: boolean | null } | null>;
  /** briefings KV gate; throw when the read fails. */
  readBriefingsKv(email: string): Promise<unknown>;
}

/** Pro if EITHER gate says so; unknown if either read fails and the other does not already prove Pro. */
export async function readProState(email: string, r: ProStateReaders): Promise<ProState> {
  const [profile, kvv] = await Promise.allSettled([r.readProfile(email), r.readBriefingsKv(email)]);
  const profilePro = profile.status === 'fulfilled' && !!(profile.value?.access_briefings || profile.value?.access_team);
  const kvPro = kvv.status === 'fulfilled' && !!kvv.value;
  if (profilePro || kvPro) return 'pro';
  if (profile.status === 'rejected' || kvv.status === 'rejected') return 'unknown';
  return 'below_pro';
}

export function planMembershipProGrant(opts: { email: string | null; isMembership: boolean; grandfather: MembershipGrandfatherStatus; amountPaidCents: number; proState: ProState; subStatus: string }): GrantDecision {
  if (!opts.isMembership) return { action: 'skip', reason: 'not_membership' };
  // Owner 2026-12-04: only memberships created before the cutoff; unknown is never a yes.
  if (opts.grandfather === 'new') return { action: 'skip', reason: 'not_grandfathered' };
  if (opts.grandfather !== 'grandfathered') return { action: 'skip', reason: 'grandfather_unknown' };
  // Stripe does not order events and retries for days: a late/replayed invoice.paid after the membership ended must
  // never grant, because no end event would follow to take it back (re-review on #2881).
  if (!GRANT_STATUSES.has(opts.subStatus)) return { action: 'skip', reason: 'sub_not_live' };
  if (!opts.email) return { action: 'skip', reason: 'no_email' };
  if (!(opts.amountPaidCents > 0)) return { action: 'skip', reason: 'not_paid' };
  if (opts.proState === 'pro') return { action: 'skip', reason: 'already_pro' };
  if (opts.proState !== 'below_pro') return { action: 'skip', reason: 'status_unknown' };
  return { action: 'grant' };
}

export type CreditsDecision =
  | { action: 'grant' }
  | { action: 'skip'; reason: 'no_email' | 'not_membership' | 'not_grandfathered' | 'grandfather_unknown' | 'not_paid' | 'sub_not_live' };

/**
 * Whether a membership invoice earns this month's Pro allowance. It does NOT depend on the Pro state: a $149
 * subscriber's invoice grants the allowance whether or not they already had Pro, and the month key makes a
 * second grant in the same month a no-op. The billing-reason rule (create / cycle only) is applied by
 * handleMembershipProInvoice, the same as for $149 Pro.
 */
export function planMembershipProCredits(opts: { email: string | null; isMembership: boolean; grandfather: MembershipGrandfatherStatus; amountPaidCents: number; subStatus: string }): CreditsDecision {
  if (!opts.isMembership) return { action: 'skip', reason: 'not_membership' };
  if (opts.grandfather === 'new') return { action: 'skip', reason: 'not_grandfathered' };
  if (opts.grandfather !== 'grandfathered') return { action: 'skip', reason: 'grandfather_unknown' };
  if (!GRANT_STATUSES.has(opts.subStatus)) return { action: 'skip', reason: 'sub_not_live' };
  if (!opts.email) return { action: 'skip', reason: 'no_email' };
  if (!(opts.amountPaidCents > 0)) return { action: 'skip', reason: 'not_paid' };
  return { action: 'grant' };
}

export interface MembershipEndDeps {
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
  listPurchases(email: string): Promise<Array<{ product_id: string | null; product_name: string | null }>>;
  /** true / false, or null when the advocate registry is unavailable (then access is KEPT: check_failed). */
  isAdvocate(email: string): boolean | null;
  /**
   * The most recent Pro OR Team grant/revoke row on record for this email (mi_admin_grants tier in ('pro','team')),
   * or null when there is none. Team counts because a Team grant also sets the briefings gate (re-review on #2881).
   */
  lastAccessGrant(email: string): Promise<{ actor: string; action: 'grant' | 'revoke'; tier: 'pro' | 'team' } | null>;
}

export type MembershipEndPlan =
  | { action: 'not_applicable' }
  | { action: 'kept'; keep: 'other_live_subscription' | 'lifetime_purchase' | 'advocate' | 'granted_elsewhere' | 'check_failed'; detail?: string }
  | { action: 'revoke' };

export async function planMembershipProEnd(email: string, endedSub: Stripe.Subscription, deps: MembershipEndDeps): Promise<MembershipEndPlan> {
  if (!email || !isMembershipProSubscription(endedSub) || !isTerminalStatus(endedSub.status)) return { action: 'not_applicable' };
  const e = email.toLowerCase().trim();
  const advocate = deps.isAdvocate(e);
  if (advocate === null) return { action: 'kept', keep: 'check_failed', detail: ADVOCATE_REGISTRY_UNAVAILABLE };
  if (advocate) return { action: 'kept', keep: 'advocate' };
  try {
    const [subs, purchases, last] = await Promise.all([deps.listSubscriptionsForEmail(e), deps.listPurchases(e), deps.lastAccessGrant(e)]);
    const otherLive = subs.some((s) => s.id !== endedSub.id && LIVE.has(s.status) && (membershipKeepsPro(s) || isMindyAppSubscription(s)));
    if (otherLive) return { action: 'kept', keep: 'other_live_subscription' };
    if (purchases.some((p) => LIFETIME_PRODUCT_IDS.has((p.product_id || '').toLowerCase()) || LIFETIME_NAME.test(p.product_name || ''))) {
      return { action: 'kept', keep: 'lifetime_purchase' };
    }
    // Revoke only when the latest Pro/Team row is THIS link's Pro grant; a later Team (or any person's) grant keeps access.
    // tier-display-ok: identifies the ledger row's kind (exact match is correct), not a plan gate.
    if (!last || last.action !== 'grant' || last.tier !== 'pro' || last.actor !== MEMBERSHIP_GRANT_ACTOR) return { action: 'kept', keep: 'granted_elsewhere' };
    return { action: 'revoke' };
  } catch (err) {
    return { action: 'kept', keep: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
}
