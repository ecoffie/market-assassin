/**
 * Member Lookup — case-by-case inquiry tool for the Command Center.
 *
 * GET /api/admin/member-lookup?password=...&email=...
 *
 * For ONE email, returns (all read-only):
 *  - lifetime paid, verified LIVE against Stripe (never the stale mirror)
 *  - current access (app Pro entitlement + briefing eligibility + tier/expiry)
 *  - known-account flags (advocate / comp / internal / test)
 *  - a recommended Founders offer (auto-grant / credit / alumni / comp) based on
 *    what they actually paid
 *
 * Built for inbound inquiries from old lifetime members asking about Mindy: staff
 * type the email, see what they paid + what to offer, and decide case-by-case.
 * NO writes — surfacing only.
 */
import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { verifyAdminPassword } from '@/lib/admin-auth';
import { advocateStatus } from '@/lib/mindy/advocate-accounts';
import { compStatus, isInternalTestAccount } from '@/lib/mindy/campaign-exclusions';

export const dynamic = 'force-dynamic';

// Founders qualification is EITHER/OR (Eric, 2026-06-29): paid >= $4,997 OR owns
// the Ultimate Giant bundle. The $2,997 discounted rate was DISCONTINUED
// 2026-07-05 — there is now a single lifetime price ($4,997), so anyone who does
// not already qualify is offered the standard $4,997 Founders Lifetime.
const FOUNDERS_AMOUNT = 4997;
const LIFETIME_RATE = 4997;
const ENTITLED_TIERS = new Set(['lifetime', '1_year', '6_month', 'subscription', 'beta_preview']);
// Owning the Ultimate Giant bundle is the MINIMUM requirement for permanent tool
// access — past buyers still had to buy it regardless of other spend (Eric, 2026-06-29).
const ULTIMATE_BUNDLE_VALUES = new Set(['ultimate', 'ultimate-govcon-bundle', 'complete']);
// ⚠️ Imported, NEVER re-listed here. This used to be a hardcoded copy, and it drifted from
// the shared set, so `flags.comp` read FALSE for people added to the shared set later, and
// the offer engine below told staff to pitch a paid plan to them. A duplicated list does not
// fail loudly; it just quietly recommends selling to people we comped on purpose.

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function isInternal(email: string) {
  return (email.split('@')[1] || '') === 'govcongiants.com';
}
function isTest(email: string) {
  const d = email.split('@')[1] || '';
  return email.includes('healthcheck') || d.endsWith('.govcongiants.com') || d.endsWith('.govcongiants.org')
    || d === 'govcongiants.test' || /(^|[^a-z])test/.test(email) || isInternalTestAccount(email);
}

/** Sum a customer's real, live, non-refunded paid charges. */
async function stripeLifetimePaid(stripe: Stripe, email: string) {
  let totalCents = 0;
  let chargeCount = 0;
  let last: number | null = null;
  const products = new Set<string>();
  const customers = await stripe.customers.list({ email: email.toLowerCase(), limit: 100 });
  for (const c of customers.data) {
    let startingAfter: string | undefined;
    do {
      const charges: Stripe.ApiList<Stripe.Charge> = await stripe.charges.list({
        customer: c.id, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const x of charges.data) {
        if (x.status === 'succeeded' && x.paid && !x.refunded && (x.amount_refunded || 0) === 0 && x.livemode !== false && x.amount > 0) {
          totalCents += x.amount;
          chargeCount++;
          if (x.description) products.add(x.description);
          if (!last || x.created > last) last = x.created;
        }
      }
      startingAfter = charges.has_more ? charges.data[charges.data.length - 1].id : undefined;
    } while (startingAfter);
  }
  return {
    lifetimeUsd: Math.round(totalCents / 100),
    chargeCount,
    lastCharge: last ? new Date(last * 1000).toISOString().slice(0, 10) : null,
    products: [...products].slice(0, 8),
    stripeCustomers: customers.data.length,
  };
}

function recommendedOffer(paidUsd: number, ownsUltimate: boolean, flags: { advocate: boolean | null; comp: boolean | null; internal: boolean; test: boolean }) {
  if (flags.internal || flags.test) return { tier: 'internal_test', label: 'Internal / test account', action: 'Not a customer — no offer' };
  if (flags.advocate === null || flags.comp === null) return { tier: 'unknown', label: 'Comp/advocate registry unavailable', action: 'Do not make an offer until the registry is configured' };
  if (flags.advocate) return { tier: 'advocate', label: 'Advocate (intentional comp)', action: 'Keep complimentary Pro' };
  if (flags.comp) return { tier: 'comp', label: 'Comp / testimonial', action: 'Keep complimentary' };
  // Founders = EITHER/OR: owns Ultimate Giant OR paid >= $4,997.
  if (ownsUltimate || paidUsd >= FOUNDERS_AMOUNT) {
    const why = ownsUltimate ? 'owns Ultimate Giant bundle' : `paid $${paidUsd.toLocaleString()} (≥ $${FOUNDERS_AMOUNT.toLocaleString()})`;
    return { tier: 'founders', label: `Founders-qualified — ${why}`, action: 'Grant Founders lifetime (permanent)' };
  }
  // Everyone else → the standard single lifetime price ($2,997 discount discontinued).
  // (tier keys 'discount'/'discount_zero' kept stable — the UI styles + notes key off them.)
  if (paidUsd >= 1) return { tier: 'discount', label: `Paid $${paidUsd.toLocaleString()} — does not meet Founders bar`, action: `Offer Founders Lifetime ($${LIFETIME_RATE.toLocaleString()})` };
  return { tier: 'discount_zero', label: 'No payment + no Ultimate Giant bundle', action: `Offer Founders Lifetime ($${LIFETIME_RATE.toLocaleString()}), or remove from Pro` };
}

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  if (!verifyAdminPassword(sp.get('password'))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  const email = (sp.get('email') || '').toLowerCase().trim();
  if (!email || !email.includes('@')) {
    return NextResponse.json({ success: false, message: 'Provide a valid ?email=' }, { status: 400 });
  }

  const supabase = getSupabase();
  if (!supabase) return NextResponse.json({ success: false, message: 'Supabase not configured' }, { status: 500 });
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey) return NextResponse.json({ success: false, message: 'Stripe not configured' }, { status: 500 });
  const stripe = new Stripe(stripeKey);

  try {
    const [paid, profileRes, classRes, settingsRes, purchasesRes] = await Promise.all([
      stripeLifetimePaid(stripe, email),
      supabase.from('user_profiles').select('company_name, access_briefings, briefings_expires_at').eq('email', email).maybeSingle(),
      supabase.from('customer_classifications').select('classification, briefings_access, briefings_expiry, classification_version').eq('email', email),
      supabase.from('user_notification_settings').select('is_active, briefings_enabled, created_at, invitation_source, trial_source').eq('user_email', email).maybeSingle(),
      // product_id, NOT bundle — no `bundle` column in this instance (see
      // founders-seats.ts). Selecting it 400'd the whole query, so `data` came
      // back null and BOTH ultimate signals below were silently lost.
      // (The waiver must sit within two lines of the select — the audit only scans that far.)
      // truncation-ok: one user_email, feeding a BOOLEAN (owns the Ultimate bundle), not a
      // population metric. One customer with 1,000 purchase rows is not a real state.
      supabase.from('purchases').select('product_id, product_name').eq('user_email', email),
    ]);

    const profile = (profileRes.data || {}) as { company_name?: string | null; access_briefings?: boolean | null; briefings_expires_at?: string | null };
    const settings = (settingsRes.data || {}) as { is_active?: boolean | null; briefings_enabled?: boolean | null; created_at?: string | null; invitation_source?: string | null; trial_source?: string | null };
    // latest classification row
    const classRows = (classRes.data || []) as Array<{ classification: string; briefings_access: string; briefings_expiry: string | null; classification_version: number | null }>;
    const latest = classRows.sort((a, b) => Number(b.classification_version || 0) - Number(a.classification_version || 0))[0] || null;

    const now = Date.now();
    const appExpiry = profile.briefings_expires_at as string | null | undefined;
    const appPro = !!profile.access_briefings && (!appExpiry || new Date(appExpiry).getTime() >= now);
    const appProSource = !profile.access_briefings ? 'none' : (!appExpiry ? 'lifetime' : (new Date(appExpiry).getTime() >= now ? 'expiring' : 'expired'));

    const tier = latest?.briefings_access || null;
    const entitledUnexpired = !!tier && ENTITLED_TIERS.has(tier) && !(latest?.briefings_expiry && new Date(latest.briefings_expiry).getTime() <= now);
    const briefingEligible = !!settings.is_active && !!settings.briefings_enabled && entitledUnexpired;

    // Ultimate Giant ownership — the minimum requirement for permanent tool access,
    // shown ALONGSIDE spend (does NOT change the offer logic). Detected from the
    // purchases ledger, the classifier, or an Ultimate-named Stripe charge.
    const purchases = (purchasesRes.data || []) as Array<{ product_id: string | null; product_name: string | null }>;
    const ultimateSignals: string[] = [];
    if (purchases.some((p) => ULTIMATE_BUNDLE_VALUES.has((p.product_id || '').toLowerCase()))) ultimateSignals.push('purchases.product_id');
    if (purchases.some((p) => /ultimate/i.test(p.product_name || ''))) ultimateSignals.push('purchase product name');
    if (latest?.classification === 'ultimate_giant') ultimateSignals.push('classification: ultimate_giant');
    if (paid.products.some((d) => /ultimate/i.test(d))) ultimateSignals.push('Stripe charge: "Ultimate"');
    const ownsUltimate = ultimateSignals.length > 0;

    const flags = {
      // null = the private registry is unavailable (shown as unknown, never as "no").
      advocate: advocateStatus(email),
      comp: compStatus(email),
      internal: isInternal(email),
      test: isTest(email),
    };
    const offer = recommendedOffer(paid.lifetimeUsd, ownsUltimate, flags);

    return NextResponse.json({
      success: true,
      email,
      found: classRows.length > 0 || !!settingsRes.data || !!profileRes.data || paid.stripeCustomers > 0,
      company: (profile.company_name as string) || null,
      paid,
      // Minimum requirement for permanent tools (shown next to spend; not a gate on the offer).
      ultimateGiant: { owns: ownsUltimate, signals: ultimateSignals },
      access: {
        appPro, appProSource, briefingsExpiry: appExpiry || null,
        briefingEligible, entitlementTier: tier, classification: latest?.classification || null,
        isActive: !!settings.is_active, briefingsEnabled: !!settings.briefings_enabled,
      },
      account: {
        invitationSource: settings.invitation_source || null,
        trialSource: settings.trial_source || null,
        joined: settings.created_at ? String(settings.created_at).slice(0, 10) : null,
      },
      flags,
      offer,
    });
  } catch (e) {
    return NextResponse.json({ success: false, message: e instanceof Error ? e.message : 'Lookup failed' }, { status: 500 });
  }
}
