/**
 * POST /api/checkout/pro-credits  (form body or query: addon=<entry|mid|growth>&billing=<monthly|annual>)
 *
 * ONE Stripe checkout for "Pro + extra monthly credits" (owner, 2026-11-23: the Pro card shows
 * $548, so the checkout must show Pro + the add-on together, not Pro alone).
 *
 * Creates a subscription Checkout Session with two items, both on the same 14-day trial as the
 * Pro trial links: the Pro price and the add-on's existing Entry/Mid/Growth price. Stripe shows
 * "14 days free, then $548.00 per month". Card required (as the trial links), promotion codes
 * allowed (as the trial links).
 *
 * POST-only for session creation: GET redirects to /pricing without creating a Stripe session so
 * crawlers, link-preview bots and prefetchers cannot mint abandoned Checkout Sessions.
 *
 * What the rest of billing does with that subscription is covered in subscription-items.ts:
 *   - Pro access: checkout.session.completed with metadata.tier (the same tiers the webhook maps).
 *   - Pro's monthly credits: the Pro line, found by amount (app-tier-subscription.ts).
 *   - The add-on's credits: the add-on line, by price id, only once it is PAID — a $0 trial line
 *     grants nothing (stripe-subscription.ts), so they start when the trial converts (or on an
 *     early "Upgrade now" non-proration subscription_update invoice).
 *
 * Fails SAFE: an unknown add-on, a Stripe error or an unresolved Pro price sends the visitor to
 * the plain Pro trial link they would have used before, never to an error page.
 */
import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe } from '@/lib/stripe';
import { addonById } from '@/lib/billing/pro-credit-addons';
import { isMindyAppSubscription, MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import { TRIAL_AGAIN_URL } from '@/lib/billing/trial-repeat-guard';
import { resolvePlan } from '@/lib/access/current-plan';
import { isProEmail } from '@/lib/access/require-pro';
import { resolveAccessTriState } from '@/lib/access/resolve-access';
import { resolvePayer } from '@/lib/mcp/payer';
import { verifyUserSession } from '@/lib/api-auth';
import { getLinkedEmails } from '@/lib/mindy/linked-emails';
import { getTwoFactorTokenFromRequest, verifyTwoFactorSessionToken } from '@/lib/two-factor-session';
import {
  PRO_ANNUAL_USD, PRO_MONTHLY_USD, PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY,
} from '@/components/public-site/pricing/app-plan-links';
import { scheduleCheckoutStarted } from '@/lib/signup-events';

export const dynamic = 'force-dynamic';

const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'https://getmindy.ai';
const BILLING_URL = `${SITE}/app?panel=settings&section=credits&tab=billing`;
const TRIAL_UNAVAILABLE_URL = `${SITE}/pricing?trial_check=unavailable`;
const TRIAL_DAYS = 14;
const MAX_STRIPE_PAGES = 20;
const LIVE_APP_STATUSES = new Set(['active', 'trialing', 'past_due']);
/** Derived from app-plan-links.ts so a Pro reprice cannot silently drift out of sync. */
const PRO_CENTS = { month: PRO_MONTHLY_USD * 100, year: PRO_ANNUAL_USD * 100 } as const;

type Interval = keyof typeof PRO_CENTS;
const priceCache = new Map<Interval, string>();

type EligibilityResult =
  | { status: 'anonymous' }
  | { status: 'eligible'; email: string }
  | { status: 'ineligible'; redirectTo: string; reason: string }
  | { status: 'unreadable'; reason: string };

/**
 * When caller identity is known (verified MI HMAC session token or Supabase session), verify
 * trial eligibility before creating another 14-day trial Checkout Session. Any unreadable check
 * fails closed (never creates a second trial or falls back to a trial Payment Link).
 */
async function checkCallerTrialEligibility(
  req: NextRequest,
  formMiToken: string | null,
): Promise<EligibilityResult> {
  let callerEmail: string | null = null;
  const miToken = formMiToken || getTwoFactorTokenFromRequest(req);
  if (miToken) {
    const tfa = verifyTwoFactorSessionToken(miToken);
    if (tfa.valid && tfa.email) {
      callerEmail = tfa.email.toLowerCase().trim();
    }
  }
  if (!callerEmail) {
    try {
      const supa = await verifyUserSession(req);
      if (supa.authenticated && supa.email) {
        callerEmail = supa.email.toLowerCase().trim();
      } else if (supa.reason === 'unavailable') {
        return { status: 'unreadable', reason: 'auth_unavailable' };
      }
    } catch (e) {
      console.error('[checkout:pro-credits] session verification threw:', e);
      return { status: 'unreadable', reason: 'auth_error' };
    }
  }
  if (!callerEmail) return { status: 'anonymous' };

  // 1) Check all Mindy entitlement / trial sources (same fail-closed checks as /api/app/me):
  //    plan, isProEmail, resolveAccessTriState (KV / user_profiles / user_notification_settings),
  //    and pooled Team seat membership. Any confirmed paid/trial/team member goes to Billing;
  //    any unreadable source fails closed (unknown is never "free").
  const [plan, proFeatures, accessTri, teamSeat] = await Promise.all([
    resolvePlan(callerEmail).catch((e) => {
      console.error('[checkout:pro-credits] resolvePlan failed; failing closed:', e);
      return null;
    }),
    isProEmail(callerEmail).catch((e) => {
      console.error('[checkout:pro-credits] isProEmail failed; failing closed:', e);
      return null;
    }),
    resolveAccessTriState(callerEmail).catch((e) => {
      console.error('[checkout:pro-credits] resolveAccessTriState failed; failing closed:', e);
      return { level: 'unknown' as const, source: 'unknown' as const, trialEndsAt: null };
    }),
    resolvePayer(callerEmail)
      .then((p) =>
        p.kind === 'pool' || p.kind === 'selection_required' || p.kind === 'pool_unavailable'
          ? true
          : p.kind === 'personal'
            ? false
            : null,
      )
      .catch((e) => {
        console.error('[checkout:pro-credits] resolvePayer failed; failing closed:', e);
        return null;
      }),
  ]);
  const isConfirmedPaidOrTrial =
    (plan !== null && plan !== 'free') ||
    proFeatures === true ||
    accessTri.level === 'pro' ||
    teamSeat === true;
  if (isConfirmedPaidOrTrial) {
    return { status: 'ineligible', redirectTo: BILLING_URL, reason: `plan_${plan ?? 'paid'}` };
  }
  if (plan !== 'free' || proFeatures !== false || accessTri.level !== 'free' || teamSeat !== false) {
    return { status: 'unreadable', reason: 'entitlement_lookup_incomplete' };
  }

  // 2) Check Stripe subscriptions across the caller's verified email + verified linked emails.
  // Require a complete linked-email lookup: degrading to [callerEmail] on error would hide an
  // existing Pro subscription on a verified linked address and allow a duplicate checkout.
  let emails: string[];
  try {
    emails = await getLinkedEmails(callerEmail, { requireComplete: true });
  } catch (e) {
    console.error('[checkout:pro-credits] Linked email lookup failed; refusing checkout:', e);
    return { status: 'unreadable', reason: 'linked_emails_unavailable' };
  }
  if (!Array.isArray(emails) || emails.length === 0) {
    console.error('[checkout:pro-credits] Linked email lookup returned empty list; refusing checkout');
    return { status: 'unreadable', reason: 'linked_emails_unavailable' };
  }

  try {
    const stripe = getStripe();
    const uniqueEmails = Array.from(new Set([callerEmail, ...emails].map((e) => e.toLowerCase().trim()).filter(Boolean)));
    const seenCustomerIds = new Set<string>();

    for (const email of uniqueEmails) {
      let custCursor: string | undefined;
      let custComplete = false;
      for (let page = 0; page < MAX_STRIPE_PAGES; page++) {
        const custPage = await stripe.customers.list({
          email,
          limit: 100,
          ...(custCursor ? { starting_after: custCursor } : {}),
        });
        const customers = custPage.data ?? [];
        for (const c of customers) {
          if (c.deleted || seenCustomerIds.has(c.id)) continue;
          seenCustomerIds.add(c.id);

          let subCursor: string | undefined;
          let subComplete = false;
          for (let sp = 0; sp < MAX_STRIPE_PAGES; sp++) {
            const subPage = await stripe.subscriptions.list({
              customer: c.id,
              status: 'all',
              limit: 100,
              ...(subCursor ? { starting_after: subCursor } : {}),
            });
            const subs = (subPage.data ?? []) as Stripe.Subscription[];
            for (const sub of subs) {
              if (!isMindyAppSubscription(sub)) continue;
              if (sub.status === 'trialing') {
                return { status: 'ineligible', redirectTo: `${SITE}${TRIAL_AGAIN_URL}`, reason: 'active_trial' };
              }
              if (LIVE_APP_STATUSES.has(sub.status) || Boolean(sub.trial_start || sub.trial_end)) {
                return { status: 'ineligible', redirectTo: BILLING_URL, reason: 'existing_or_prior_trial' };
              }
            }
            if (!subPage.has_more) {
              subComplete = true;
              break;
            }
            const lastSubId = subs[subs.length - 1]?.id;
            if (!lastSubId || lastSubId === subCursor) break;
            subCursor = lastSubId;
          }
          if (!subComplete) {
            return { status: 'unreadable', reason: 'stripe_subscriptions_incomplete' };
          }
        }
        if (!custPage.has_more) {
          custComplete = true;
          break;
        }
        const lastCustId = customers[customers.length - 1]?.id;
        if (!lastCustId || lastCustId === custCursor) break;
        custCursor = lastCustId;
      }
      if (!custComplete) {
        return { status: 'unreadable', reason: 'stripe_customers_incomplete' };
      }
    }
  } catch (e) {
    console.error('[checkout:pro-credits] Stripe trial eligibility check failed; failing closed:', e);
    return { status: 'unreadable', reason: 'stripe_lookup_failed' };
  }

  return { status: 'eligible', email: callerEmail };
}

/** The live Pro price id: env override first, else the Mindy app product's active price at the Pro amount. */
async function proPriceId(interval: Interval): Promise<string | null> {
  const env = interval === 'month' ? process.env.STRIPE_PRO_PRICE_MONTHLY : process.env.STRIPE_PRO_PRICE_ANNUAL;
  if (env) return env;
  const hit = priceCache.get(interval);
  if (hit) return hit;
  const prices = await getStripe().prices.list({ product: MINDY_APP_PRODUCT, active: true, type: 'recurring', limit: 100 });
  const match = prices.data.filter((p) => p.unit_amount === PRO_CENTS[interval] && p.recurring?.interval === interval);
  // Exactly one candidate, or we do not guess.
  if (match.length !== 1) {
    console.error(`[checkout:pro-credits] ${match.length} Pro ${interval} prices found; falling back to the plain trial link`);
    return null;
  }
  priceCache.set(interval, match[0].id);
  return match[0].id;
}

/** GET never creates a Stripe Checkout Session (prevents crawler/link-preview session spam). */
export async function GET() {
  return NextResponse.redirect(`${SITE}/pricing`, 303);
}

export async function POST(req: NextRequest) {
  let addonParam = req.nextUrl.searchParams.get('addon');
  let billingParam = req.nextUrl.searchParams.get('billing');
  let formMiToken: string | null = null;
  const ct = (req.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
    try {
      const form = await req.formData();
      const formAddon = form.get('addon');
      const formBilling = form.get('billing');
      const rawToken = form.get('mi_token');
      if (typeof formAddon === 'string' && formAddon) addonParam = formAddon;
      if (typeof formBilling === 'string' && formBilling) billingParam = formBilling;
      if (typeof rawToken === 'string' && rawToken.trim()) formMiToken = rawToken.trim();
    } catch { /* fall back to query params */ }
  }

  const eligibility = await checkCallerTrialEligibility(req, formMiToken);
  if (eligibility.status === 'ineligible') {
    return NextResponse.redirect(eligibility.redirectTo, 303);
  }
  if (eligibility.status === 'unreadable') {
    if (eligibility.reason === 'linked_emails_unavailable') {
      return NextResponse.json(
        {
          success: false,
          error: 'Unable to verify linked billing addresses right now. Please try again shortly or manage your plan in Billing.',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return NextResponse.redirect(TRIAL_UNAVAILABLE_URL, 303);
  }

  const annual = billingParam === 'annual';
  const interval: Interval = annual ? 'year' : 'month';
  const fallback = annual ? PRO_TRIAL_ANNUAL : PRO_TRIAL_MONTHLY;
  const addon = addonById(addonParam);
  if (!addon) return NextResponse.redirect(fallback, 303);

  try {
    const [pro, extra] = [await proPriceId(interval), annual ? addon.annualPriceId : addon.monthlyPriceId];
    if (!pro || !extra) return NextResponse.redirect(fallback, 303);

    const tier = annual ? 'briefings_annual' : 'briefings_monthly';
    const metadata = { tier, pro_addon: addon.id, source: 'pricing_pro_card' };
    const session = await getStripe().checkout.sessions.create({
      mode: 'subscription',
      // Pro FIRST: anything that still reads the first line item sees the Pro plan.
      line_items: [{ price: pro, quantity: 1 }, { price: extra, quantity: 1 }],
      subscription_data: { trial_period_days: TRIAL_DAYS, metadata },
      payment_method_collection: 'always',
      allow_promotion_codes: true,
      metadata,
      ...(eligibility.status === 'eligible' ? { customer_email: eligibility.email } : {}),
      success_url: eligibility.status === 'anonymous'
        ? `${SITE}/app/signup?paid=1`
        : `${SITE}/app?trial=started`,
      cancel_url: `${SITE}/pricing`,
    });
    if (!session.url) return NextResponse.redirect(fallback, 303);
    // Log the checkout initiation so the scorecard can measure the checkout → trial gap
    // (Phase 2: log each checkout step after "Start Trial"). Fire-and-forget; never changes the redirect.
    scheduleCheckoutStarted(`mindy-pro-${interval}`, 'pricing_pro_card', {
      addon: addon.id,
      billing: annual ? 'annual' : 'monthly',
      tier,
      stripe_session_id: session.id,
    }, eligibility.status === 'eligible' ? eligibility.email : null);
    return NextResponse.redirect(session.url, 303);
  } catch (e) {
    console.error('[checkout:pro-credits] session create failed; falling back to the plain trial link:', e);
    return NextResponse.redirect(fallback, 303);
  }
}
