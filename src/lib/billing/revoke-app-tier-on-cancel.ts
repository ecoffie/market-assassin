/**
 * Guards and store writes for the ONE-TIME repair of accounts that kept Mindy Pro / Team after their Stripe
 * subscription ended (scripts/revoke-cancelled-app-tier.ts). Taken from #1930.
 *
 * The FORWARD path is not here: since 2026-11-13 /api/stripe-webhook ends app access on a terminal Mindy app
 * subscription (endAppAccessIfNoOtherSource in app-subscription-end.ts). Accounts whose subscription ended before
 * that (measured 2026-11-07: 26 still held Pro) were never revoked; this module serves only that repair.
 *
 * WHAT IT REFUSES TO REVOKE (each is a real way Pro is held WITHOUT the ended subscription)
 *   - another live or recoverable Pro/Team subscription on the same email (any Stripe customer)
 *   - a lifetime Mindy purchase or classification, or a legacy bundle (grandfathered)
 *   - a live off-Stripe prepaid entitlement (mcp_prepaid_entitlements)
 *   - a MANUAL grant: any admin_manual / admin_bulk / comp row in access_grants for briefings or team, or any
 *     mi_admin_grants row for the email (Eric, 2026-11-30: a hand-onboarded buyer was granted manually)
 *   - a Team SEAT: an active team_owner / team_member org_members row (Team access from someone's pool)
 *   - advocate (comp Pro by design) and staff accounts
 * A guard that cannot be ESTABLISHED (query error) also blocks: wrongly leaving access on is the status quo;
 * wrongly cutting off a payer is the incident.
 *
 * Only the briefings/Team entitlement is revoked. Other one-time tool purchases are separate grants and untouched.
 */
import { createHash } from 'node:crypto';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { revokeBriefingsAccess } from '@/lib/briefings/access';
import { briefingGrantForCustomer } from '@/lib/briefings/product-entitlement';
import { advocateStatus } from '@/lib/mindy/advocate-accounts';
import { getStaffRole } from '@/lib/api-auth';
import { PRO_AMOUNTS, TEAM_AMOUNTS } from '@/lib/mcp/app-tier-subscription';

export type AppTier = 'pro' | 'team';

/**
 * Which profile flags a just-ended subscription paid for. A Pro subscription never
 * clears access_team: Team may come from someone else's pool or a separate purchase.
 */
export const CLEARS_TEAM_FLAG: Record<AppTier, boolean> = { pro: false, team: true };

/**
 * Statuses of ANOTHER subscription that HOLD a revocation. This is a conservative
 * safeguard for the cancellation repair, NOT an entitlement rule: an unpaid, paused or
 * incomplete subscription does not qualify anyone for Pro. It only means "don't cut
 * this person off on the strength of a different subscription ending" — unpaid/paused
 * can recover, and incomplete is a new checkout awaiting its first payment (3DS).
 * Do not reuse this set to decide who HAS access. Shared with
 * scripts/revoke-cancelled-app-tier.ts.
 */
export const HOLD_REVOKE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);

/** Which app tier a subscription pays for, from its price amount (same rule as the credit grant). */
export function appTierOfSubscription(sub: Pick<Stripe.Subscription, 'items'>): AppTier | null {
  let tier: AppTier | null = null;
  for (const item of sub.items?.data ?? []) {
    const amount = item.price?.unit_amount ?? null;
    if (amount == null) continue;
    if (TEAM_AMOUNTS.has(amount)) return 'team';
    if (PRO_AMOUNTS.has(amount)) tier = 'pro';
  }
  return tier;
}

export interface AppSubFact { id: string; status: string; tier: string; endedAt: string | null; periodEnd: string | null; cancelAtPeriodEnd: boolean }

export type AppSubVerdict = 'paid_access_ended' | 'still_paid' | 'scheduled_to_cancel' | 'paid_period_not_over' | 'period_end_unknown' | 'never_paid' | 'no_app_sub';

/**
 * Has PAID access ended for every app-tier subscription this person holds? Only `paid_access_ended` is eligible for the
 * repair. Never inside a paid period: a canceled subscription whose current_period_end is still in the future (e.g.
 * cancelled immediately mid-period) is `paid_period_not_over`.
 */
export function appSubVerdict(appSubs: AppSubFact[], now: number): { verdict: AppSubVerdict; paidEnded: AppSubFact[] } {
  const live = appSubs.filter((s) => HOLD_REVOKE_STATUSES.has(s.status));
  const paidEnded = appSubs.filter((s) => s.status === 'canceled' && s.endedAt && Date.parse(s.endedAt) <= now);
  let verdict: AppSubVerdict;
  if (!appSubs.length) verdict = 'no_app_sub';
  else if (live.some((s) => s.cancelAtPeriodEnd)) verdict = 'scheduled_to_cancel';
  else if (live.length) verdict = 'still_paid';
  else if (appSubs.some((s) => s.periodEnd && Date.parse(s.periodEnd) > now)) verdict = 'paid_period_not_over';
  // Unknown is never zero: a canceled subscription with no current_period_end cannot prove its paid period is over.
  else if (appSubs.some((s) => s.status === 'canceled' && !s.periodEnd)) verdict = 'period_end_unknown';
  else if (!paidEnded.length) verdict = 'never_paid';
  else verdict = 'paid_access_ended';
  return { verdict, paidEnded };
}

export type PlanRow = { email: string; account: string; customerIds: string[]; subIds: string[]; tier: AppTier };

/** Hash of exactly what --go would act on (account, its Stripe ids, the tier to clear), order-independent. No emails. */
export function planHash(rows: Array<Omit<PlanRow, 'email'>>): string {
  const body = rows.map((r) => `${r.account}|${r.customerIds.join(',')}|${r.subIds.join(',')}|${r.tier}`).sort().join('\n');
  return createHash('sha256').update(body).digest('hex').slice(0, 16);
}

export interface RevokeGuardFacts {
  email: string;
  /** null = could not be established */
  otherLiveAppSub: boolean | null;
  prepaidLive: boolean | null;
  purchases: Array<{ product_name?: string | null; amount_paid?: number | null }> | null;
  /** null = no classification row; undefined = could not be established */
  classificationAccess: string | null | undefined;
  /** Any manual / comp / bulk grant on record (null = could not be established). */
  manualGrant: boolean | null;
  /** An active Team seat (team_owner / team_member) in any org (null = could not be established). */
  teamSeat: boolean | null;
}

/** Pure decision: returns why NOT to revoke, or null to proceed. */
export function revokeBlockReason(f: RevokeGuardFacts): string | null {
  if (getStaffRole(f.email) !== 'none') return 'staff_account';
  // Registry unknown blocks the revoke: treating it as "not an advocate" would silently revoke an advocate's comp Pro.
  const advocate = advocateStatus(f.email);
  if (advocate === null) return 'guard_unknown:advocate_registry';
  if (advocate) return 'advocate_account';
  if (f.otherLiveAppSub === null) return 'guard_unknown:other_subscriptions';
  if (f.otherLiveAppSub) return 'other_live_app_subscription';
  if (f.prepaidLive === null) return 'guard_unknown:prepaid';
  if (f.prepaidLive) return 'live_prepaid_entitlement';
  if (f.manualGrant === null) return 'guard_unknown:manual_grants';
  if (f.manualGrant) return 'manual_grant';
  if (f.teamSeat === null) return 'guard_unknown:team_seat';
  if (f.teamSeat) return 'team_seat';
  if (f.purchases === null) return 'guard_unknown:purchases';
  if (f.classificationAccess === undefined) return 'guard_unknown:classification';
  if (String(f.classificationAccess || '') === 'lifetime') return 'lifetime_classification';
  const grant = briefingGrantForCustomer(f.purchases);
  if (grant.earns && grant.access === 'lifetime') return 'lifetime_purchase';
  if (f.purchases.some((p) => /bundle/i.test(p.product_name || ''))) return 'legacy_bundle_grandfathered';
  return null;
}

/** Any OTHER live Pro/Team subscription on any Stripe customer with this email. */
async function hasOtherLiveAppSub(stripe: Stripe, email: string, endedSubId: string | null): Promise<boolean | null> {
  try {
    // Union of two lookups, because each misses something the other catches:
    //   - customers.list({ email }) is strongly consistent but case-SENSITIVE, so it misses
    //     a customer created as "Name@Domain.com";
    //   - customers.search is case-insensitive but EVENTUALLY consistent (up to ~1 min), so
    //     it can miss a customer created by a re-subscribe moments before this cancel.
    const [listed, searched] = await Promise.all([
      stripe.customers.list({ email, limit: 100 }),
      stripe.customers.search({ query: `email:'${email.replace(/'/g, "\\'")}'`, limit: 100 }),
    ]);
    if (listed.has_more || searched.has_more) return null; // can't see them all → unknown
    const byId = new Map([...listed.data, ...searched.data].map((c) => [c.id, c]));
    for (const c of byId.values()) {
      const subs = await stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 100 });
      if (subs.has_more) return null;
      for (const s of subs.data) {
        if (s.id === endedSubId) continue;
        if (HOLD_REVOKE_STATUSES.has(s.status) && appTierOfSubscription(s)) return true;
      }
    }
    return false;
  } catch (e) {
    console.error(`[revoke-app-tier] could not list subscriptions for account ${accountRef(email)}:`, e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** Account reference for logs: a short hash, never the email (the console carries aggregates only). */
export const accountRef = (email: string) => createHash('sha256').update(email.toLowerCase().trim()).digest('hex').slice(0, 12);

/**
 * Case-insensitive EXACT match on an email column (Reviewer A on #2823: legacy rows can be mixed case, and an exact
 * lowercase `.eq` would miss a manual grant or a Team seat). LIKE wildcards are escaped; PostgREST also treats `*` as a
 * wildcard and has no escape for it, so an email containing `*` returns null (the guard is then UNKNOWN and blocks).
 * Callers post-filter rows to an exact case-insensitive match, so an escaped pattern can never match another address.
 */
export function ciEmailPattern(email: string): string | null {
  if (email.includes('*')) return null;
  return email.replace(/[\\%_]/g, (c) => `\\${c}`);
}
const sameEmail = (v: unknown, email: string) => String(v ?? '').toLowerCase().trim() === email.toLowerCase().trim();

async function hasLivePrepaid(sb: SupabaseClient, email: string): Promise<boolean | null> {
  const pat = ciEmailPattern(email);
  if (pat === null) return null;
  const today = new Date().toISOString().slice(0, 10);
  const { data, error } = await sb
    .from('mcp_prepaid_entitlements')
    .select('user_email')
    .ilike('user_email', pat)
    .eq('status', 'active')
    .gte('access_ends_on', today)
    .limit(25);
  if (error) {
    console.error(`[revoke-app-tier] prepaid lookup failed for account ${accountRef(email)}:`, error.message);
    return null;
  }
  return (data ?? []).some((r: { user_email?: string }) => sameEmail(r.user_email, email));
}

async function loadPurchases(sb: SupabaseClient, email: string) {
  const pat = ciEmailPattern(email);
  if (pat === null) return null;
  const { data, error } = await sb
    .from('purchases')
    .select('user_email, product_name, amount_paid')
    .ilike('user_email', pat);
  if (error) {
    console.error(`[revoke-app-tier] purchases lookup failed for account ${accountRef(email)}:`, error.message);
    return null;
  }
  return ((data ?? []) as Array<{ user_email?: string; product_name?: string | null; amount_paid?: number | null }>)
    .filter((r) => sameEmail(r.user_email, email));
}

async function loadClassificationAccess(sb: SupabaseClient, email: string): Promise<string | null | undefined> {
  const pat = ciEmailPattern(email);
  if (pat === null) return undefined;
  const { data, error } = await sb
    .from('customer_classifications')
    .select('email, briefings_access')
    .ilike('email', pat)
    .limit(25);
  if (error) {
    console.error(`[revoke-app-tier] classification lookup failed for account ${accountRef(email)}:`, error.message);
    return undefined;
  }
  const rows = ((data ?? []) as Array<{ email?: string; briefings_access?: string | null }>).filter((r) => sameEmail(r.email, email));
  // Several spellings: any lifetime row wins (conservative: it blocks the revoke).
  if (rows.some((r) => r.briefings_access === 'lifetime')) return 'lifetime';
  return rows[0]?.briefings_access ?? null;
}

const MANUAL_SOURCES = ['admin_manual', 'admin_bulk', 'comp'];
const TEAM_SEAT_ROLES = ['team_owner', 'team_member'];

async function hasManualGrant(sb: SupabaseClient, email: string): Promise<boolean | null> {
  const pat = ciEmailPattern(email);
  if (pat === null) return null;
  const [grants, admin] = await Promise.all([
    sb.from('access_grants').select('email').ilike('email', pat).in('capability', ['briefings', 'team']).in('source', MANUAL_SOURCES).limit(25),
    sb.from('mi_admin_grants').select('target_email').ilike('target_email', pat).limit(25),
  ]);
  if (grants.error || admin.error) {
    console.error(`[revoke-app-tier] manual-grant lookup failed for account ${accountRef(email)}:`, grants.error?.message ?? admin.error?.message);
    return null;
  }
  return (grants.data ?? []).some((r: { email?: string }) => sameEmail(r.email, email))
    || (admin.data ?? []).some((r: { target_email?: string }) => sameEmail(r.target_email, email));
}

async function hasTeamSeat(sb: SupabaseClient, email: string): Promise<boolean | null> {
  const pat = ciEmailPattern(email);
  if (pat === null) return null;
  const { data, error } = await sb.from('org_members').select('user_email').ilike('user_email', pat).eq('status', 'active').in('role', TEAM_SEAT_ROLES).limit(25);
  if (error) {
    console.error(`[revoke-app-tier] team-seat lookup failed for account ${accountRef(email)}:`, error.message);
    return null;
  }
  return (data ?? []).some((r: { user_email?: string }) => sameEmail(r.user_email, email));
}

/**
 * Establish every alternative-entitlement fact for an email. `endedSubId` is the
 * subscription being revoked (excluded from the "other live sub" check); pass null
 * to count every live app-tier subscription.
 */
export async function gatherGuardFacts(
  sb: SupabaseClient,
  stripe: Stripe,
  email: string,
  endedSubId: string | null,
): Promise<RevokeGuardFacts> {
  const [otherLiveAppSub, prepaidLive, purchases, classificationAccess, manualGrant, teamSeat] = await Promise.all([
    hasOtherLiveAppSub(stripe, email, endedSubId),
    hasLivePrepaid(sb, email),
    loadPurchases(sb, email),
    loadClassificationAccess(sb, email),
    hasManualGrant(sb, email),
    hasTeamSeat(sb, email),
  ]);
  return { email, otherLiveAppSub, prepaidLive, purchases, classificationAccess, manualGrant, teamSeat };
}

/**
 * Clear the Pro (and, for Team, the Team) entitlement from every store that grants
 * it. Fails soft: each store is independent, failures are returned, never thrown.
 */
export async function applyRevoke(sb: SupabaseClient, email: string, tier: AppTier, profileId?: string | null): Promise<string[]> {
  const failures: string[] = [];
  const now = new Date().toISOString();
  // An email with a PostgREST wildcard (`*`) can't be matched exactly: refuse every write (the run then STOPS).
  const pattern = ciEmailPattern(email);
  if (pattern === null) return ['email contains "*": cannot match it exactly, nothing written'];
  // 1) KV: the gate hasBriefingsAccess checks FIRST. Cut entry before the Supabase writes.
  try {
    await revokeBriefingsAccess(email);
  } catch (e) {
    failures.push(`kv: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 2) Profile flags: the fallback hasBriefingsAccess falls through to (+ Team tier).
  try {
    const patch: Record<string, unknown> = { access_briefings: false, briefings_expires_at: null, updated_at: now };
    if (CLEARS_TEAM_FLAG[tier]) patch.access_team = false;
    // By the profile row id when known (Reviewer B on #2823): a mixed-case email on the row cannot defeat the write.
    const { error } = profileId
      ? await sb.from('user_profiles').update(patch).eq('id', profileId)
      : await sb.from('user_profiles').update(patch).eq('email', email);
    if (error) failures.push(`user_profiles: ${error.message}`);
  } catch (e) {
    failures.push(`user_profiles: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 3) Notification settings: stops briefing SENDING, and clears the stale paid flag.
  try {
    const { error } = await sb
      .from('user_notification_settings')
      .update({ briefings_enabled: false, paid_status: false, updated_at: now })
      .ilike('user_email', pattern);
    if (error) failures.push(`user_notification_settings: ${error.message}`);
  } catch (e) {
    failures.push(`user_notification_settings: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 4) customer_classifications: the briefing CRON's audience (fetchBriefingEntitlements).
  try {
    const { error } = await sb
      .from('customer_classifications')
      .update({ briefings_access: 'none', has_active_subscription: false, updated_at: now })
      .ilike('email', pattern);
    if (error) failures.push(`customer_classifications: ${error.message}`);
  } catch (e) {
    failures.push(`customer_classifications: ${e instanceof Error ? e.message : String(e)}`);
  }
  return failures;
}
