/**
 * /api/cron/grant-mcp-pro-credits — monthly MCP-credit grant for PAYING subscribers + comp.
 *
 * GOS Decision #019 (2026-07-20): recurring credits require a recurring payment.
 *   • Active Pro sub ($149/mo)   → PRO_MONTHLY_CREDITS  (1,500 — read packages.ts, not this line)
 *   • Active $99 Pro Member plan created BEFORE the grandfather cutoff → PRO_MONTHLY_CREDITS (owner 2026-12-04;
 *     matched by product id, src/lib/billing/app-subscription-end.ts MEMBERSHIP_PRO_PRODUCTS)
 *   • Active Team sub ($499/mo)  → TEAM_MONTHLY_CREDITS  (1,000 — the header said 750, stale; corrected 2026-09-08)
 *   • Internal team (comp)       → INTERNAL_MONTHLY_CREDITS (25,000)
 *   • Advocates (comp)           → PRO_MONTHLY_CREDITS (same as Pro)
 *   • Sponsored (comp, sponsor-funded) → per-entitlement allowance, TOP-UP not add
 *
 * ⚠️ The subscriber audience is enumerated from ACTIVE Stripe subscriptions (classified by
 * price amount), NOT the KV `briefings:*` access gate — 716 have access but only ~49 pay, so
 * keying off access is exactly what caused the 2026-07-15 accident. Lifetime/founders are NOT
 * here (they get a ONE-TIME 200 via scripts/grant-member-mcp-credits.ts, not a monthly grant).
 * Idempotent per month via applyCreditOnce(key='pro:<email>:<YYYY-MM>').
 *
 * Mindy Day annual promo (src/lib/billing/mindy-day-annual-promo.ts): an annual Pro/Team
 * plan bought Nov 28 – Dec 5 2026 gets 2x its allowance every month of its first paid year.
 * Same key, so a month already granted at 1x is never topped up or granted again.
 *
 * RUNS DAILY, not just on the 1st. On the 1st it is the scheduled monthly grant;
 * every other day it is a SELF-HEAL pass that costs nothing when healthy (the
 * idempotency key makes it a no-op) and catches anyone the purchase-time grant
 * missed. Before both existed, the monthly-only cadence meant a subscriber who
 * paid on the 2nd waited ~30 days — 9 of 26 paying Pro subs sat at zero credits
 * on 2026-07-30 for exactly that reason. A mid-cycle heal fires a Slack alert,
 * because a heal means the purchase path missed someone.
 */
import { primaryItem } from '@/lib/billing/subscription-items';
import { teamSeatPlanForPriceId } from '@/lib/billing/team-seat-plans';
import { isMembershipProSubscription, membershipGrandfatherStatus } from '@/lib/billing/app-subscription-end';
import { promoMultiplier, type PromoSubscription } from '@/lib/billing/mindy-day-annual-promo';
import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { applyCreditOnce } from '@/lib/mcp/credits';
import { activeSponsorEntitlements, topUpToCeiling } from '@/lib/mcp/sponsor-entitlements';
import { listActivePrepaidEntitlements, catchUpPrepaidMonths, dueMonths, monthlyGrantKey, accessDate, accessIsLive, type PrepaidEntitlement } from '@/lib/mcp/prepaid-entitlements';
import { collectCreditHealth, claimAlertOnce } from '@/lib/mcp/credit-health';
import { PRO_MONTHLY_CREDITS, TEAM_MONTHLY_CREDITS, INTERNAL_MONTHLY_CREDITS } from '@/lib/mcp/packages';
import { INTERNAL_TEAM_EMAILS } from '@/lib/api-auth';
import { advocateAccountsOrNull } from '@/lib/mindy/advocate-accounts';
import { proAllowanceDecision } from '@/lib/mcp/pro-allowance';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert } from '@/lib/ops-alert-dedup';
import { getWriteClient } from '@/lib/supabase/server-clients';
import {
  listPooledOrgsBySubscription, replenishPool, routeSubscriptionGrants, isPoolSchemaMissing, promoPoolCeiling,
  type PooledOrg,
} from '@/lib/mcp/team-pools';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// App-tier subscription price amounts (cents). MCP subs ($99/$249/$999) are NOT here — they
// get MCP credits via the MCP subscription webhook, not this grant.
const PRO_AMOUNTS = new Set([14900, 149000, 4900]);   // Pro $149/mo · $1,490/yr · $49 grandfathered
const TEAM_AMOUNTS = new Set([49900, 499000, 402700]);         // Team $499/mo · $4,990/yr · $4,027/yr (current annual)

const INTERNAL_TEAM = Array.from(new Set(
  [...INTERNAL_TEAM_EMAILS, 'branden@govcongiants.com', 'eric@govcongiants.com'].map((e) => e.toLowerCase().trim()),
));

type Group = 'internal' | 'advocate' | 'pro-sub' | 'team-sub' | 'sponsored' | 'prepaid';

// `mode` decides HOW the amount is applied, and the two are not interchangeable:
//   'add'    — grant the full amount on top of whatever is there (paid/comp allowances)
//   'topup'  — raise the balance TO the amount, granting only the shortfall (sponsored)
// A sponsored top-up must never reduce a balance, so a large existing balance simply
// means nothing is owed this month.
type Target = { email: string; amount: number; group: Group; mode: 'add' | 'topup' };

// A candidate before resolution — `mode` is assigned by consider() when it lands in the
// final map, so sources that only ever 'add' (Stripe subs) need not spell it out.
type Candidate = { email: string; amount: number; group: Group; subscriptionId?: string };

/** Enumerate ACTIVE Stripe subscriptions → paying Pro/Team subscribers. Surfaces (never swallows)
 *  a Stripe failure so a monthly run that couldn't read subs is flagged, not silently a no-op. */
async function activeSubscribers(): Promise<{
  subs: Candidate[]; activeIds: Set<string>; promoBySub: Map<string, number>; error: string | null;
}> {
  const key = process.env.STRIPE_SECRET_KEY;
  const activeIds = new Set<string>();
  // Mindy Day annual promo multiplier per subscription (only entries > 1). Read by the pool
  // loop, which only has the PooledOrg, not the subscription.
  const promoBySub = new Map<string, number>();
  if (!key) return { subs: [], activeIds, promoBySub, error: 'STRIPE_SECRET_KEY missing' };
  const stripe = new Stripe(key);
  const subs: Candidate[] = [];
  try {
    for await (const s of stripe.subscriptions.list({ status: 'active', limit: 100, expand: ['data.customer'] })) {
      // EVERY active subscription id is recorded: a pooled org can sit on ANY plan
      // (Team, or a multi-seat MCP plan like Growth), not only the app tiers below.
      activeIds.add(s.id);
      // Mindy Day annual promo (src/lib/billing/mindy-day-annual-promo.ts): an annual plan
      // bought Nov 28 – Dec 5 2026 gets 2x its allowance for its first paid year. It only
      // multiplies the amount below; the audience and the monthly key are unchanged.
      const mult = promoMultiplier(s as unknown as PromoSubscription);
      if (mult > 1) promoBySub.set(s.id, mult);
      // Pro + credit add-on subscriptions have two items: read the Pro/Team one.
      // Unknown unit_amount stays null (never coerced to 0), so a missing price skips instead
      // of looking like a free line.
      const rawAmt = primaryItem(s)?.price?.unit_amount;
      const amt = typeof rawAmt === 'number' ? rawAmt : null;
      // Team by seats: matched by price id (its amounts collide with credit plans), seats x 1,500.
      const seat = s.items.data.map((i) => teamSeatPlanForPriceId(i.price?.id)).find(Boolean) ?? null;
      const cust = s.customer;
      const email = (cust && typeof cust !== 'string' && !cust.deleted ? cust.email : null)?.toLowerCase();
      if (!email) continue;
      if (seat) subs.push({ email, amount: seat.plan.credits * mult, group: 'team-sub', subscriptionId: s.id });
      else if (amt !== null && PRO_AMOUNTS.has(amt)) subs.push({ email, amount: PRO_MONTHLY_CREDITS * mult, group: 'pro-sub', subscriptionId: s.id });
      // A Team subscription whose organization is provisioned for pooling replenishes
      // its POOL instead (routeSubscriptionGrants below). Until it is provisioned, the
      // allowance still lands on the billing contact's personal balance, as before.
      else if (amt !== null && TEAM_AMOUNTS.has(amt)) subs.push({ email, amount: TEAM_MONTHLY_CREDITS * mult, group: 'team-sub', subscriptionId: s.id });
      // $99 Pro Member plan: grandfathered to the full Pro package (owner 2026-12-04), so the same
      // monthly Pro allowance on the same key. Matched by PRODUCT id, never by amount ($99 is also an
      // MCP credit plan's price). 1x: the Mindy Day promo is for annual Pro/Team purchases only.
      // GRANDFATHERED only (owner 2026-12-04): a membership created on/after MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, or with
      // an unreadable created date, earns nothing.
      else if (isMembershipProSubscription(s) && membershipGrandfatherStatus(s) === 'grandfathered') subs.push({ email, amount: PRO_MONTHLY_CREDITS, group: 'pro-sub', subscriptionId: s.id });
    }
  } catch (e) {
    return { subs, activeIds, promoBySub, error: (e as Error).message || 'stripe subscription enumeration failed' };
  }
  return { subs, activeIds, promoBySub, error: null };
}

/**
 * Pooled orgs keyed by subscription. Before the pooled-credits migration is applied the
 * columns do not exist — that is the LEGACY state (no pools; every grant stays personal),
 * reported as `poolMode: 'legacy'`, not an error. Any other failure is an error, and the
 * caller then withholds Team personal grants this run rather than risk granting a pooled
 * subscription twice (the daily self-heal retries).
 */
async function pooledOrgs(): Promise<{ bySub: Map<string, PooledOrg>; poolMode: 'active' | 'legacy'; poolError: string | null }> {
  try {
    return { bySub: await listPooledOrgsBySubscription(), poolMode: 'active', poolError: null };
  } catch (e) {
    if (isPoolSchemaMissing(e)) return { bySub: new Map(), poolMode: 'legacy', poolError: null };
    return { bySub: new Map(), poolMode: 'active', poolError: (e as Error).message || 'pooled org lookup failed' };
  }
}

/** Resolve final per-email targets (dedupe; keep the highest amount when an email matches twice). */
async function buildTargets(month: string): Promise<{
  targets: Target[]; pools: PooledOrg[]; promoBySub: Map<string, number>; subError: string | null; sponsorError: string | null;
  advocateError: string | null;
  poolError: string | null; poolMode: 'active' | 'legacy';
  proSuppressed: { email: string; reason: string; detail: string }[];
  prepaid: PrepaidEntitlement[]; prepaidError: string | null;
  /** The private registry was unavailable: the advocate segment got NO grants this run (partial, never "healthy"). */
  advocateRegistryUnavailable: boolean;
}> {
  const proSuppressed: { email: string; reason: string; detail: string }[] = [];
  const byEmail = new Map<string, Target>();
  // NO STACKING (policy, Eric 2026-09-15): one grant per account per month, the HIGHEST
  // applicable allowance across every source. This dedupe IS the rule — adding a source
  // here inherits it, whereas a second cron granting under its own idempotency key would
  // stack, because each key would legitimately be unclaimed.
  const consider = (email: string, amount: number, group: Group, mode: 'add' | 'topup' = 'add') => {
    const e = email.toLowerCase().trim();
    const prev = byEmail.get(e);
    if (!prev || amount > prev.amount) byEmail.set(e, { email: e, amount, group, mode });
  };
  for (const email of INTERNAL_TEAM) consider(email, INTERNAL_MONTHLY_CREDITS, 'internal');
  // Registry unavailable: skip ONLY the advocate segment so other segments still run,
  // but surface advocateError so the run records an anomaly (500 + ops alert) for retry.
  const advocates = advocateAccountsOrNull();
  const advocateError = advocates === null
    ? 'MINDY_PRIVATE_ACCOUNT_REGISTRIES unavailable: advocate segment skipped'
    : null;
  if (advocateError) {
    console.error('[grant-mcp-pro-credits] advocate registry unavailable: advocate segment SKIPPED this run (no advocate grants); other segments proceed');
  }
  for (const { email } of advocates ?? []) {
    if (!INTERNAL_TEAM.includes(email)) consider(email, PRO_MONTHLY_CREDITS, 'advocate');
  }
  const { subs, activeIds, promoBySub, error } = await activeSubscribers();
  const { bySub, poolMode, poolError } = await pooledOrgs();
  const routed = routeSubscriptionGrants(
    subs.map((s) => ({ email: s.email, amount: s.amount, group: s.group, subscriptionId: s.subscriptionId ?? '' })),
    bySub,
    activeIds,
  );
  for (const s of routed.personal) {
    // Pool lookup failed (not merely "not migrated yet"): withhold TEAM personal grants this
    // run so a pooled subscription can never be granted twice. Pro grants are unaffected.
    if (poolError && s.group === 'team-sub') continue;
    // Team supersedes Pro: a Pro allowance for someone whose calls bill a TEAM pool is
    // credit they can never spend, so it is not granted (src/lib/mcp/pro-allowance.ts).
    if (s.group === 'pro-sub') {
      const d = await proAllowanceDecision(s.email);
      if (!d.grant) { proSuppressed.push({ email: s.email, reason: d.reason, detail: d.detail }); continue; }
    }
    consider(s.email, s.amount, s.group as Group);
  }
  // Sponsored accounts. A smaller paid plan must not reduce a sponsored benefit, and the
  // sponsorship stands until its own expiry — both follow from taking the higher amount.
  const { entitlements, error: sponsorError } = await activeSponsorEntitlements();
  for (const ent of entitlements) consider(ent.userEmail, ent.monthlyAllowance, 'sponsored', 'topup');
  // Prepaid (off-Stripe) Pro: same allowance semantics as a Pro subscription, dated. Only
  // entitlements whose window covers THIS month (and whose access is live) join the
  // audience; past months whose grant was missed are released by catchUpPrepaidMonths()
  // in the handler, also only while access is live. The Team-supersedes-Pro check
  // applies exactly as it does to a Stripe Pro subscriber.
  const { entitlements: prepaidAll, error: prepaidError } = await listActivePrepaidEntitlements(month);
  const prepaid: PrepaidEntitlement[] = [];
  for (const ent of prepaidAll) {
    const d = await proAllowanceDecision(ent.userEmail);
    if (!d.grant) { proSuppressed.push({ email: ent.userEmail, reason: d.reason, detail: d.detail }); continue; }
    prepaid.push(ent);
    if (dueMonths(ent, month).includes(month) && accessIsLive(ent, accessDate())) consider(ent.userEmail, ent.monthlyCredits, 'prepaid');
  }
  return {
    targets: [...byEmail.values()], pools: routed.pools, promoBySub, subError: error, sponsorError, advocateError,
    poolError, poolMode, proSuppressed, prepaid, prepaidError, advocateRegistryUnavailable: advocates === null,
  };
}

export async function GET(request: NextRequest) {
  const isVercelCron = hasValidCronSecret(request);
  const hasSecret = hasValidCronSecret(request);
  const isAdmin = request.nextUrl.searchParams.get('password') === process.env.ADMIN_PASSWORD;
  if (!isVercelCron && !hasSecret && !isAdmin) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const preview = request.nextUrl.searchParams.get('preview') === '1';
  const now = new Date();
  const month = now.toISOString().slice(0, 7); // YYYY-MM
  // On the 1st this is the scheduled monthly grant (everyone is expected to be
  // granted). On any other day it is the DAILY SELF-HEAL pass: idempotent by the
  // same pro:<email>:<YYYY-MM> key, so it grants only whoever upstream missed.
  const isMonthStart = now.getUTCDate() === 1;
  const { targets, pools, promoBySub, subError, sponsorError, advocateError, poolError, poolMode, proSuppressed, prepaid, prepaidError, advocateRegistryUnavailable } = await buildTargets(month);
  // An account whose billing context could not be established got NO Pro grant this run.
  // That is a deferral (the daily self-heal retries), but it must be loud, never silent.
  const proDeferred = proSuppressed.filter((p) => p.reason === 'payer_unresolved');
  const byGroup = targets.reduce<Record<string, number>>((a, t) => { a[t.group] = (a[t.group] || 0) + 1; return a; }, {});

  if (preview) {
    return NextResponse.json({
      success: true, preview: true, month, audience: targets.length, byGroup, subError, sponsorError, advocateError, poolError, poolMode,
      ...(advocateRegistryUnavailable ? { partial: true, partialReason: 'advocate_registry_unavailable' } : {}),
      proSuppressed,
      pools: pools.map((p) => ({ orgId: p.orgId, name: p.name, seatLimit: p.seatLimit, monthlyCredits: p.monthlyCredits })),
      rates: { pro: PRO_MONTHLY_CREDITS, team: TEAM_MONTHLY_CREDITS, internal: INTERNAL_MONTHLY_CREDITS },
      mindyDayPromoSubscriptions: [...promoBySub.keys()],
      prepaidError,
      prepaid: prepaid.map((p) => ({
        email: p.userEmail, monthlyCredits: p.monthlyCredits, firstMonth: p.firstMonth, lastMonth: p.lastMonth,
        accessEndsOn: p.accessEndsOn, dueThrough: dueMonths(p, month),
      })),
      targets: targets.map((t) => ({ email: t.email, amount: t.amount, group: t.group, mode: t.mode })),
    });
  }

  let granted = 0, alreadyHad = 0;
  const errors: string[] = [];
  const healed: string[] = [];
  // Sponsored top-ups that needed nothing (balance already above the ceiling). Counted
  // separately because 'granted 0' here is HEALTHY, not a miss.
  let sponsoredSatisfied = 0;
  for (const { email, amount, group, mode } of targets) {
    if (amount <= 0) continue;
    try {
      // ONE key per account per month regardless of source — the no-stacking rule
      // enforced at the write, not just in the resolver above.
      const key = monthlyGrantKey(email, month);
      // Comp allowances (internal team, advocates) are not a customer funding event, so they
      // carry their own reason and never reset the ChatGPT auto-recharge attribution window
      // (owner decision 2026-10-03). Paid Pro/Team subscribers keep `pro_monthly`.
      const allowanceReason = group === 'internal' || group === 'advocate' ? 'comp_monthly' : 'pro_monthly';
      const { applied, grantedAmount } = mode === 'topup'
        ? await topUpToCeiling(key, email, amount, 'sponsor_monthly')
            .then((r) => ({ applied: r.applied, grantedAmount: r.granted }))
        : await applyCreditOnce(key, email, amount, allowanceReason)
            .then((r) => ({ applied: r.applied, grantedAmount: amount }));
      if (applied && mode === 'topup' && grantedAmount === 0) sponsoredSatisfied++;
      if (applied) {
        granted++;
        // SELF-HEAL SIGNAL: on the 1st-of-month run every paying sub is expected to
        // be granted. On any OTHER day, a paying sub that still needed a grant means
        // something upstream missed them — the purchase webhook didn't fire, or they
        // subscribed mid-cycle before that path existed. Worth naming, not just
        // counting: this is the case that left 9 paying subs at zero in Jul 2026.
        if (!isMonthStart && (group === 'pro-sub' || group === 'team-sub' || group === 'prepaid')) healed.push(email);
      } else alreadyHad++;
    } catch (err) {
      errors.push(`${email}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Prepaid catch-up: months inside a prepaid window that NO path claimed (the job was
  // down across a month boundary). Each is claimed under the same monthly key, so a month
  // granted here can never be granted again by this job, a retry, or a Stripe sub. Only
  // while access is live: after it expires a missed grant is forfeited (reported below).
  const prepaidCatchUp = await catchUpPrepaidMonths(prepaid, month, accessDate(now));
  for (const g of prepaidCatchUp.granted) healed.push(`${g.email} (${g.month})`);
  errors.push(...prepaidCatchUp.errors);

  // ── Pool replenishment: one top-up per pooled org per month (idempotent per month +
  // allowance; never stacked, never refilled by spending). Annual pooled plans land here
  // every month too — they are replenished monthly, not granted 12x up front.
  let poolsReplenished = 0, poolsAlreadyFull = 0, poolCreditsGranted = 0;
  for (const org of pools) {
    try {
      // Mindy Day promo: double the pool's allowance, but never top up a month already
      // replenished at the normal allowance (promoPoolCeiling explains why).
      const mult = promoBySub.get(org.subscriptionId) ?? 1;
      const ceiling = mult > 1 ? await promoPoolCeiling(org, month, mult) : org.monthlyCredits;
      const r = await replenishPool(ceiling === org.monthlyCredits ? org : { ...org, monthlyCredits: ceiling }, month);
      if (r.applied && r.granted > 0) { poolsReplenished++; poolCreditsGranted += r.granted; }
      else poolsAlreadyFull++;
    } catch (err) {
      errors.push(`pool ${org.orgId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Awareness: a run that couldn't grant correctly must fail LOUD (record 'error' + alert),
  // not report success with 0 grants. The internal team is a static list, so the audience can
  // never legitimately be below it — a smaller audience means the sub enumeration broke.
  // `nothingHappened` only means a broken run on the monthly pass. On a daily
  // self-heal run granting 0 is the HEALTHY case (everyone already has credits) —
  // alerting on it would page every single day.
  const nothingHappened = isMonthStart && granted === 0 && alreadyHad === 0;
  const tooSmall = targets.length < INTERNAL_TEAM.length;
  // A failed sponsor or advocate registry read is an anomaly for the same reason a failed Stripe read is:
  // it silently drops a whole audience segment from the grant while the run would otherwise report success.
  // The advocate registry is split out of the generic anomaly alert: it has its own accurately worded, once-a-day
  // alert below. It still makes the run incomplete (500, never reported healthy), so `anomaly` includes it.
  const genuineAnomaly = Boolean(subError) || Boolean(sponsorError) || Boolean(prepaidError) || Boolean(poolError) || proDeferred.length > 0 || errors.length > 0 || nothingHappened || tooSmall;
  const anomaly = genuineAnomaly || Boolean(advocateError);

  const summary = {
    month, audience: targets.length, byGroup, granted, alreadyHad, subError, sponsorError, advocateError,
    sponsoredSatisfied,
    prepaidError, prepaidEntitlements: prepaid.length,
    prepaidCatchUp: { granted: prepaidCatchUp.granted, alreadyClaimed: prepaidCatchUp.alreadyClaimed, forfeited: prepaidCatchUp.forfeited },
    poolMode, poolError, pools: pools.length, poolsReplenished, poolsAlreadyFull, poolCreditsGranted,
    mindyDayPromoSubscriptions: promoBySub.size,
    proSuppressed,
    errors: errors.slice(0, 10),
    mode: isMonthStart ? 'monthly-grant' : 'daily-self-heal',
    healed: healed.slice(0, 20),
    healedCount: healed.length,
  };

  // A HEAL IS A SIGNAL, NOT A SUCCESS. A paying subscriber needing a mid-cycle
  // grant means the purchase-time path missed them. The credits are now fixed, so
  // this is not an anomaly (no 500) — but it must be visible, or the same silent
  // gap that left 9 paying subs at zero simply repairs itself invisibly forever.
  // Slack, not email, per the ops-alert rule.
  // CAPTURE THE DELIVERY RESULT. sendOpsAlert returns { ok, error } and only
  // THROWS on an unexpected exception — a Slack rejection (bot not in channel,
  // bad channel id, no target configured) resolves with ok:false. The old
  // `.catch()` therefore caught nothing, the return value was discarded, and a
  // dropped alert looked identical to a delivered one.
  //
  // That is not hypothetical: on 2026-07-31 this pass healed 7 paying
  // subscribers (ledger confirms 9 pro_monthly grants at 09:01:03-07) and NO
  // Slack message arrived, with the route still reporting success. An alert you
  // cannot verify was delivered is not an alert.
  let healAlert: { ok: boolean; error?: string } | null = null;
  if (healed.length > 0) {
    healAlert = await sendOpsAlert({
      subject: `MCP credits self-healed for ${healed.length} paying subscriber(s)`,
      html: `<p>The daily self-heal pass granted credits to paying subscribers who should already have had them — the purchase-time grant likely missed them.</p>`
        + `<p><b>Healed:</b> ${healed.join(', ')}</p>`
        + `<p>Credits are now correct. Worth checking why the Stripe invoice.paid path did not fire.</p>`
        + `<pre>${JSON.stringify(summary, null, 2)}</pre>`,
    }).catch((e) => ({ ok: false, error: (e as Error).message }));
    if (!healAlert.ok) {
      // Loud in the log AND in the response body, so the next person debugging a
      // missing alert sees the reason instead of eliminating causes for an hour.
      console.error(`[mcp-grant] HEAL ALERT NOT DELIVERED (${healAlert.error}) — healed: ${healed.join(', ')}`);
    }
  }
  if (anomaly) {
    // Registry-unavailable: the advocate segment alone was skipped (everyone else was granted). One dedicated alert a
    // day, because this cron runs daily and the condition lasts until the env is fixed; the generic ANOMALY alert below
    // (paying-subscriber wording, no dedupe) would otherwise page on every run. The gate fails OPEN (a read failure
    // sends), and sendOpsAlert commits the dedupe state only after Slack accepts the post.
    let registryAlert: { ok: boolean; error?: string } | null = null;
    if (advocateError) {
      const registryAlertKey = 'mcp_grant_advocate_registry_unavailable';
      const registryFingerprint = `${month}:${now.toISOString().slice(0, 10)}`;
      try {
        const gate = await shouldSendAlert(getWriteClient(), registryAlertKey, registryFingerprint);
        if (gate.send) {
          registryAlert = await sendOpsAlert({
            subject: 'MCP credit grant incomplete: advocate refills skipped (private account registry unavailable)',
            html: `<p>The MCP credit grant could not read the private account registry (MINDY_PRIVATE_ACCOUNT_REGISTRIES is missing or malformed), so the advocate segment got no refill this run. Every other segment was granted, and the run is marked incomplete (500) so it retries.</p>`
              + `<p>Restore the registry configuration, then redeploy. The next run grants the advocates (idempotent per month).</p>`,
            alertKey: registryAlertKey,
            dedupe: { key: registryAlertKey, fingerprint: registryFingerprint },
          });
        }
      } catch (e) {
        registryAlert = { ok: false, error: (e as Error).message };
      }
      if (registryAlert && !registryAlert.ok) console.error(`[mcp-grant] REGISTRY ALERT NOT DELIVERED: ${registryAlert.error}`);
    }
    // Ops alert → Slack (was email; internal health alerts were burying the inbox).
    const anomalyAlert = genuineAnomaly ? await sendOpsAlert({
      subject: `MCP credit grant ANOMALY — ${month}`,
      html: `<p>The MCP credit grant ran but looks wrong — check it did not silently skip paying subscribers.</p>`
        + `<pre>${JSON.stringify(summary, null, 2)}</pre>`,
    }).catch((e) => ({ ok: false, error: (e as Error).message })) : null;
    // Same trap as the heal alert: a Slack rejection RESOLVES with ok:false, it
    // does not throw. The 500 below is the durable signal either way, but a
    // silently-dropped anomaly alert should still be visible in the log.
    if (anomalyAlert && !anomalyAlert.ok) console.error(`[mcp-grant] ANOMALY ALERT NOT DELIVERED: ${anomalyAlert.error}`);
    // Non-2xx → the dispatcher records status='error' in cron_job_runs, and the dispatcher-watchdog
    // surfaces it. This is the "we are aware" hook, on top of the mcp_credit_ledger grant rows.
    return NextResponse.json({
      success: false, anomaly: true,
      ...(advocateError ? { partial: true, partialReason: 'advocate_registry_unavailable', registryAlertDelivered: registryAlert?.ok ?? null } : {}),
      ...summary, healAlertDelivered: healAlert?.ok ?? null, healAlertError: healAlert?.error ?? null,
    }, { status: 500 });
  }

  // ── SPONSORED-CREDIT WATCH. Detection runs ALWAYS and is always reported; only the
  // outbound notification is gated. MCP_CREDIT_ALERTS defaults OFF (Eric, 2026-09-15 —
  // notifications stay off pending review), so today this records findings in the
  // response and the log and sends nothing. Flip the flag after reviewing what it
  // WOULD have sent — the same log-only rollout the extraction guard used.
  //
  // Why this lives here: exhaustion was invisible for four days on a real account while
  // 59 rejection rows accumulated. The data existed; nothing looked at it.
  const creditHealth = await collectCreditHealth().catch((e) => ({
    checkedAt: new Date().toISOString(), lowBalance: [], exhausted: [],
    sponsoredAccounts: null as number | null,
    errors: [`collectCreditHealth threw: ${e instanceof Error ? e.message : String(e)}`],
  }));
  const alertsEnabled = process.env.MCP_CREDIT_ALERTS === 'true';
  const today = new Date().toISOString().slice(0, 10);
  const wouldAlert: string[] = [];
  const sentAlerts: string[] = [];
  for (const f of [...creditHealth.exhausted, ...creditHealth.lowBalance]) {
    // Dedupe per account PER TYPE PER DAY — 59 rejections must yield one alert, not 59.
    const claimed = await claimAlertOnce(f.kind, f.userEmail, today).catch(() => true);
    if (!claimed) continue;
    wouldAlert.push(`${f.kind}:${f.userEmail}`);
    if (!alertsEnabled) continue;
    const r = await sendOpsAlert({
      subject: `Sponsored account ${f.kind === 'exhausted' ? 'OUT OF CREDITS' : 'low on credits'} — ${f.userEmail}`,
      html: `<p>${f.detail}</p><p><b>Sponsor:</b> ${f.sponsorName ?? 'unknown'}</p>`,
    }).catch((e) => ({ ok: false, error: (e as Error).message }));
    // Capture the delivery result — sendOpsAlert RESOLVES ok:false on a Slack rejection,
    // it does not throw, so a dropped alert otherwise looks identical to a delivered one.
    if (r.ok) sentAlerts.push(f.userEmail);
    else console.error(`[mcp-grant] credit alert NOT delivered for ${f.userEmail}: ${r.error}`);
  }
  if (wouldAlert.length > 0 && !alertsEnabled) {
    console.warn(`[mcp-grant] credit alerts DETECTED but suppressed (MCP_CREDIT_ALERTS off): ${wouldAlert.join(', ')}`);
  }

  // healAlertDelivered: true = Slack accepted it · false = dropped (see
  // healAlertError) · null = nothing to alert about. Distinguishing "no alert
  // needed" from "alert failed" is the whole point.
  return NextResponse.json({
    success: true,
    ...summary,
    healAlertDelivered: healAlert?.ok ?? null,
    healAlertError: healAlert?.error ?? null,
    // The watch reports even when it sends nothing — a suppressed alert must still be
    // visible, or "notifications off" silently becomes "detection off".
    creditHealth: {
      ...creditHealth,
      alertsEnabled,
      alertsDetected: wouldAlert,
      alertsSent: sentAlerts,
    },
  });
}
