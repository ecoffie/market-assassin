import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { grantBriefingsAccess, revokeBriefingsAccess } from '@/lib/briefings/access';
import { sendBundleEmail, sendMarketIntelligenceWelcomeEmail } from '@/lib/send-email';
import { updateAccessFlags } from '@/lib/supabase/user-profiles';
import { getStripe } from '@/lib/stripe';
import { ensureNotificationSettings } from '@/lib/onboarding/ensure-notification-settings';
import { briefingGrantForPurchase } from '@/lib/briefings/product-entitlement';
import { shouldRecordTrialStarted, recordTrialStarted } from '@/lib/signup-events';
// `Stripe` imported for TYPES; the client is created lazily via getStripe() so
// this route never instantiates Stripe at build time (missing build-env key).

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

export async function POST(request: Request) {
  const body = await request.text();
  const headersList = await headers();
  const sig = headersList.get('stripe-signature');

  let event: Stripe.Event;

  // Signature verification is MANDATORY. This route used to fall back to JSON.parse(body) whenever the
  // stripe-signature header was absent (a "development" path), so any caller could post an unsigned event and
  // reach handlers that write the Stripe mirror and customer_classifications and grant or revoke access.
  // Fail closed: no secret configured, no signature, or a bad signature → nothing is processed.
  if (!webhookSecret) {
    console.error('[webhooks/stripe] STRIPE_WEBHOOK_SECRET is not set: refusing the event');
    return NextResponse.json({ error: 'Webhook not configured' }, { status: 500 });
  }
  if (!sig) {
    return NextResponse.json({ error: 'Missing stripe-signature' }, { status: 400 });
  }
  try {
    event = getStripe().webhooks.constructEvent(body, sig, webhookSecret);
  } catch (err) {
    console.error('Webhook signature verification failed:', err);
    return NextResponse.json(
      { error: 'Webhook signature verification failed' },
      { status: 400 }
    );
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // Log the webhook event
  await supabase.from('stripe_webhook_log').insert({
    event_id: event.id,
    event_type: event.type,
    object_id: (event.data.object as any).id,
    object_type: event.data.object.object,
    livemode: event.livemode,
    raw_payload: event.data.object,
    processed: false,
  });

  try {
    switch (event.type) {
      // Customer events
      case 'customer.created':
      case 'customer.updated':
        await handleCustomer(supabase, event.data.object as Stripe.Customer);
        break;

      case 'customer.deleted':
        await handleCustomerDeleted(supabase, event.data.object as Stripe.Customer);
        break;

      // Charge events
      case 'charge.succeeded':
        await handleChargeSucceeded(supabase, event.data.object as Stripe.Charge);
        break;

      case 'charge.refunded':
        await handleChargeRefunded(supabase, event.data.object as Stripe.Charge);
        break;

      // Subscription events
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await handleSubscription(supabase, event.data.object as Stripe.Subscription);
        break;

      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(supabase, event.data.object as Stripe.Subscription);
        break;

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    // Mark as processed
    await supabase
      .from('stripe_webhook_log')
      .update({ processed: true })
      .eq('event_id', event.id);

    // Trigger classification refresh for affected customer
    const customerId = getCustomerIdFromEvent(event);
    if (customerId) {
      await refreshCustomerClassification(supabase, customerId);
    }

    return NextResponse.json({ received: true, type: event.type });
  } catch (error) {
    console.error('Error processing webhook:', error);

    // Log the error
    await supabase
      .from('stripe_webhook_log')
      .update({
        processed: false,
        error_message: error instanceof Error ? error.message : 'Unknown error',
      })
      .eq('event_id', event.id);

    return NextResponse.json(
      { error: 'Webhook processing failed' },
      { status: 500 }
    );
  }
}

// Handle customer create/update
async function handleCustomer(supabase: any, customer: Stripe.Customer) {
  const { error } = await supabase.from('stripe_customers').upsert({
    id: customer.id,
    email: customer.email || '',
    name: customer.name,
    phone: customer.phone,
    metadata: customer.metadata || {},
    created_at: new Date(customer.created * 1000).toISOString(),
    livemode: customer.livemode,
    deleted: false,
  });

  if (error) {
    console.error('Error upserting customer:', error);
    throw error;
  }
}

// Handle customer deletion
async function handleCustomerDeleted(supabase: any, customer: Stripe.Customer) {
  const { error } = await supabase
    .from('stripe_customers')
    .update({ deleted: true })
    .eq('id', customer.id);

  if (error) {
    console.error('Error marking customer as deleted:', error);
    throw error;
  }
}

// Handle successful charge
async function handleChargeSucceeded(supabase: any, charge: Stripe.Charge) {
  // First, ensure customer exists
  if (charge.customer && typeof charge.customer === 'string') {
    const customer = await getStripe().customers.retrieve(charge.customer);
    if (!('deleted' in customer)) {
      await handleCustomer(supabase, customer);
    }
  }

  const enrichedMetadata = await enrichChargeMetadata(charge);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chargeAny = charge as any;
  const { error } = await supabase.from('stripe_charges').upsert({
    id: charge.id,
    customer_id: typeof charge.customer === 'string' ? charge.customer : charge.customer?.id,
    amount: charge.amount,
    currency: charge.currency,
    status: charge.status,
    description: charge.description,
    receipt_email: charge.receipt_email,
    invoice_id: typeof chargeAny.invoice === 'string' ? chargeAny.invoice : chargeAny.invoice?.id,
    payment_intent_id: typeof charge.payment_intent === 'string'
      ? charge.payment_intent
      : charge.payment_intent?.id,
    metadata: enrichedMetadata,
    created_at: new Date(charge.created * 1000).toISOString(),
    livemode: charge.livemode,
    refunded: charge.refunded,
    amount_refunded: charge.amount_refunded,
  });

  if (error) {
    console.error('Error upserting charge:', error);
    throw error;
  }

  await applyPurchaseAutomation(supabase, charge, enrichedMetadata);
}

async function findCheckoutSessionForCharge(charge: Stripe.Charge) {
  const paymentIntentId = typeof charge.payment_intent === 'string'
    ? charge.payment_intent
    : charge.payment_intent?.id;

  if (!paymentIntentId) return null;

  try {
    const sessions = await getStripe().checkout.sessions.list({
      payment_intent: paymentIntentId,
      limit: 1,
      expand: ['data.line_items.data.price.product'],
    } as Stripe.Checkout.SessionListParams);

    return sessions.data[0] || null;
  } catch (error) {
    console.warn(`Unable to resolve checkout session for charge ${charge.id}:`, error);
    return null;
  }
}

function getChargeEmail(charge: Stripe.Charge, session: Stripe.Checkout.Session | null): string {
  return (
    session?.customer_email ||
    session?.customer_details?.email ||
    charge.billing_details?.email ||
    charge.receipt_email ||
    ''
  ).toLowerCase().trim();
}

function getSessionProductName(session: Stripe.Checkout.Session | null): string | null {
  const lineItems = (session as Stripe.Checkout.Session & {
    line_items?: { data?: Array<{ description?: string | null; price?: { product?: string | Stripe.Product | Stripe.DeletedProduct | null } | null }> };
  } | null)?.line_items?.data;

  const line = lineItems?.[0];
  const product = line?.price?.product;
  if (product && typeof product !== 'string' && !('deleted' in product)) {
    return product.name || null;
  }

  return line?.description || null;
}

function deriveAccessFromPurchase({
  session,
  metadata,
  productName,
  amount,
}: {
  session: Stripe.Checkout.Session | null;
  metadata: Record<string, unknown>;
  productName: string;
  amount: number;
}): { tier?: string; bundle?: string } {
  const sessionMetadata = session?.metadata || {};
  const metadataBundle = sessionMetadata.bundle || metadata.bundle;
  const metadataTier = sessionMetadata.tier || metadata.tier;
  const normalizedName = productName.toLowerCase();

  let bundle = typeof metadataBundle === 'string' ? metadataBundle : undefined;
  let tier = typeof metadataTier === 'string' ? metadataTier : undefined;

  if (!bundle) {
    if (normalizedName.includes('ultimate') && normalizedName.includes('bundle')) {
      bundle = 'ultimate';
    } else if (normalizedName.includes('pro giant') && normalizedName.includes('bundle')) {
      bundle = 'pro';
    } else if (normalizedName.includes('starter') && normalizedName.includes('bundle')) {
      bundle = 'starter';
    } else if (amount >= 149600 && amount <= 149800) {
      bundle = 'ultimate';
    } else if (amount >= 99600 && amount <= 99800) {
      bundle = 'pro';
    }
  }

  if (!tier) {
    if (
      normalizedName.includes('market intelligence') || normalizedName.includes('daily briefing') || normalizedName.includes('briefing')
      // Mindy Pro is the flagship product but its checkout description isn't
      // "briefings" — recognize its real names too (was silently unprovisioned).
      || normalizedName.includes('mindy pro') || normalizedName.includes('pro member')
      || normalizedName.includes('mindy ai') || normalizedName.includes('mi pro')
      || normalizedName.includes('founders')
    ) {
      tier = normalizedName.includes('lifetime')
        ? 'briefings_lifetime'
        : normalizedName.includes('annual')
          ? 'briefings_annual'
          : 'briefings';
    } else if (normalizedName.includes('federal contractor database')) {
      tier = 'contractor_db';
    } else if (normalizedName.includes('recompete')) {
      tier = 'recompete';
    } else if (normalizedName.includes('team monthly')) {
      tier = 'team_monthly';
    } else if (normalizedName.includes('team annual')) {
      tier = 'team_annual';
    }
  }

  // Mindy Team — this webhook previously had NO Team branch, so Team purchases
  // routed here were dropped with zero access granted. Recognize by price ID
  // (most reliable — the annual payment link ships with empty metadata) or, as a
  // backstop, by the Team price points ($499/mo, $4,990/yr). updateAccessFlags
  // sets access_team + access_briefings for these tiers.
  if (!tier && !bundle) {
    const priceId = typeof metadata.price_id === 'string' ? metadata.price_id : '';
    if (priceId === 'price_1TZxaaK5zyiZ50PBzhQJ1Pk8' || amount === 49900) {
      tier = 'team_monthly';
    } else if (priceId === 'price_1TZxcAK5zyiZ50PBcBg0ZvoV' || amount === 499000) {
      tier = 'team_annual';
    }
  }

  // Mindy Pro + Mindy lifetime checkouts use payment links that inject NO tier
  // metadata, and recurring subscription charges carry a generic "Subscription"
  // description — so neither the metadata nor the name path resolves a tier and
  // the buyer was never provisioned (Eric, 2026-06-29). Map the known Mindy prices
  // by amount as the backstop: $149/mo + $1,490/yr = Mindy Pro (briefings);
  // $2,997 bootcamp + $4,997 Founders = lifetime.
  if (!tier && !bundle) {
    if (amount === 14900 || amount === 149000) tier = 'briefings';
    else if (amount === 299700 || amount === 499700) tier = 'briefings_lifetime';
  }

  return { tier, bundle };
}

async function applyPurchaseAutomation(
  supabase: any,
  charge: Stripe.Charge,
  metadata: Record<string, unknown>
) {
  if (charge.status !== 'succeeded' || charge.refunded || charge.amount <= charge.amount_refunded) return;

  const session = await findCheckoutSessionForCharge(charge);
  const email = getChargeEmail(charge, session);
  if (!email) return;

  const productName =
    getSessionProductName(session) ||
    String(metadata.product_name || '') ||
    charge.description ||
    '';
  const { tier, bundle } = deriveAccessFromPurchase({
    session,
    metadata,
    productName,
    amount: charge.amount,
  });

  // ENROLL FIRST — BEFORE the tier/bundle gate below.
  // A real, unrefunded charge means a paying customer, whether or not the product maps
  // to a known tier. This return used to skip enrollment entirely for unmapped products,
  // so those buyers never got a settings row and were invisible to every send path —
  // 6 of the 20 stranded payers found 2026-08-19 had no stripe_session_id at all,
  // i.e. they arrived on THIS path rather than checkout.session.completed.
  const preEnroll = await ensureNotificationSettings(
    supabase,
    email,
    typeof charge.customer === 'string' ? charge.customer : charge.customer?.id || null,
  );
  if (preEnroll.outcome === 'failed') {
    console.error(`[stripe/webhooks] AUTO-ENROLL FAILED for ${email}: ${preEnroll.error}`);
  }

  if (!tier && !bundle) return;

  const updates = await updateAccessFlags(email, tier, bundle);
  if (updates.access_briefings) {
    await grantBriefingsAccess(email);
  }

  // Handled by ensureNotificationSettings() above (which surfaces its error rather than
  // discarding it, as this upsert did). Re-run so paid_status / stripe_customer_id
  // reflect the tier/bundle resolved since; idempotent.
  const enroll = await ensureNotificationSettings(
    supabase,
    email,
    typeof charge.customer === 'string' ? charge.customer : charge.customer?.id || null,
  );
  if (enroll.outcome === 'failed') {
    console.error(`[stripe/webhooks] settings refresh FAILED for ${email}: ${enroll.error}`);
  } else if (enroll.needsTargeting) {
    console.log(`[stripe/webhooks] ${email} is reachable but has NO targeting — needs onboarding`);
  }

  if (bundle && session) {
    const customerName = session.customer_details?.name || charge.billing_details?.name || undefined;
    await sendBundleEmail({ to: email, customerName, bundle });
  } else if (updates.access_briefings) {
    const customerName = session?.customer_details?.name || charge.billing_details?.name || undefined;
    await sendMarketIntelligenceWelcomeEmail({ to: email, customerName });
  }
}

async function enrichChargeMetadata(charge: Stripe.Charge): Promise<Record<string, unknown>> {
  const metadata: Record<string, unknown> = { ...(charge.metadata || {}) };
  if (metadata.product_name || metadata.product_id) return metadata;

  const chargeAny = charge as any;
  const invoiceId = typeof chargeAny.invoice === 'string' ? chargeAny.invoice : chargeAny.invoice?.id;
  if (!invoiceId) return metadata;

  try {
    const invoice: any = await getStripe().invoices.retrieve(invoiceId, {
      expand: ['lines.data.price.product'],
    });
    const line = invoice.lines?.data?.find((item: any) => item.price?.product) || invoice.lines?.data?.[0];
    const product = line?.price?.product;

    if (product) {
      metadata.product_id = typeof product === 'string' ? product : product.id;
      metadata.product_name = typeof product === 'string' ? line?.description : product.name;
    } else if (line?.description || invoice.description || charge.description) {
      metadata.product_name = line?.description || invoice.description || charge.description;
    }

    if (line?.price?.id) metadata.price_id = line.price.id;
    if (invoice.subscription) {
      metadata.subscription_id = typeof invoice.subscription === 'string'
        ? invoice.subscription
        : invoice.subscription.id;
    }
  } catch (error) {
    console.warn(`Unable to enrich charge ${charge.id} from invoice ${invoiceId}:`, error);
  }

  return metadata;
}

// Handle charge refund
async function handleChargeRefunded(supabase: any, charge: Stripe.Charge) {
  const { error } = await supabase
    .from('stripe_charges')
    .update({
      refunded: charge.refunded,
      amount_refunded: charge.amount_refunded,
      status: charge.status,
    })
    .eq('id', charge.id);

  if (error) {
    console.error('Error updating refunded charge:', error);
    throw error;
  }
}

// Handle subscription create/update
async function handleSubscription(supabase: any, subscription: Stripe.Subscription) {
  // Get plan info from first item
  const item = subscription.items?.data?.[0];
  const plan = item?.plan;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sub = subscription as any;
  const { error } = await supabase.from('stripe_subscriptions').upsert({
    id: subscription.id,
    customer_id: typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer?.id,
    status: subscription.status,
    current_period_start: sub.current_period_start
      ? new Date(sub.current_period_start * 1000).toISOString()
      : null,
    current_period_end: sub.current_period_end
      ? new Date(sub.current_period_end * 1000).toISOString()
      : null,
    cancel_at_period_end: subscription.cancel_at_period_end,
    canceled_at: subscription.canceled_at
      ? new Date(subscription.canceled_at * 1000).toISOString()
      : null,
    ended_at: subscription.ended_at
      ? new Date(subscription.ended_at * 1000).toISOString()
      : null,
    trial_start: subscription.trial_start
      ? new Date(subscription.trial_start * 1000).toISOString()
      : null,
    trial_end: subscription.trial_end
      ? new Date(subscription.trial_end * 1000).toISOString()
      : null,
    metadata: subscription.metadata || {},
    created_at: new Date(subscription.created * 1000).toISOString(),
    livemode: subscription.livemode,
    plan_id: plan?.id,
    plan_amount: plan?.amount,
    plan_interval: plan?.interval,
  });

  if (error) {
    console.error('Error upserting subscription:', error);
    throw error;
  }

  // trial_started — the bottom of the free→trial / lead-magnet→trial funnels (scorecard levers 9 & 10)
  // and the top of trial→paid (lever 5). A paid Mindy trial STARTS when a Mindy-app subscription enters
  // `trialing` with a trial_start. The mirror row above already records trial_start/trial_end/status; this
  // event gives the scorecard a clean, countable stream without joining stripe_subscriptions to
  // signup_events by email. Idempotent on subscription id, so a `customer.subscription.updated` that
  // re-fires while still trialing writes one row, not many. Never throws, never 500s the webhook.
  if (shouldRecordTrialStarted({ id: subscription.id, status: subscription.status, trial_start: subscription.trial_start as number | null | undefined, trial_end: subscription.trial_end as number | null | undefined })) {
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    // Best-effort email: the MCP checkout route stamps user_email in subscription metadata; otherwise
    // read it from the stripe_customers mirror (customer.created usually lands first). A missing email
    // still records the event with the customer id in metadata so the scorecard can join later.
    let email: string | null = (subscription.metadata as { user_email?: string } | null)?.user_email ?? null;
    if (!email && customerId) {
      try {
        const { data: cust } = await supabase.from('stripe_customers').select('email').eq('id', customerId).maybeSingle();
        email = (cust as { email?: string } | null)?.email ?? null;
      } catch (lookupErr) {
        console.warn('[webhooks/stripe] trial_started email lookup failed (non-fatal):', (lookupErr as Error)?.message);
      }
    }
    await recordTrialStarted(
      { email, subscriptionId: subscription.id, customerId: customerId ?? null, trialStart: subscription.trial_start as number | null, trialEnd: subscription.trial_end as number | null },
      { db: supabase },
    );
  }
}

/**
 * Handle subscription deletion — mark the row AND revoke the entitlement.
 *
 * THIS USED TO ONLY MARK THE ROW. A cancelled subscriber kept full Mindy access
 * forever: nothing touched KV `briefings:<email>` (the PRIMARY gate — hasBriefingsAccess
 * checks it FIRST and returns true on a hit, never reaching Supabase), nor
 * user_profiles.access_briefings, nor user_notification_settings. Audit 2026-08-03:
 * 10 of 12 accounts carrying paid_status=true had Stripe subscriptions cancelled months
 * earlier, some back to March. /api/admin/revoke-access does not cover this either —
 * it only accepts five legacy products and 'briefings' is not one of them.
 *
 * Stripe fires this at PERIOD END for a cancel-at-period-end (the normal path), so
 * revoking here is correct: the customer has already had the time they paid for.
 *
 * ORDER MATTERS: KV first. It is the gate that actually decides access, so if the
 * Supabase writes fail we have still cut off entry rather than leaving a live key
 * behind a "revoked" profile.
 *
 * FAILS SOFT, deliberately. Each step is independent and logged; one failure never
 * aborts the rest and never throws past the stripe_subscriptions update. A webhook
 * that 500s gets retried by Stripe, and a partial revoke re-run is harmless
 * (idempotent) — but losing the row update because KV was down would be worse.
 */
async function handleSubscriptionDeleted(supabase: any, subscription: Stripe.Subscription) {
  const { error } = await supabase
    .from('stripe_subscriptions')
    .update({
      status: 'canceled',
      ended_at: new Date().toISOString(),
    })
    .eq('id', subscription.id);

  if (error) {
    console.error('Error updating deleted subscription:', error);
    throw error;
  }

  // Resolve the customer's email — the subscription object carries only an ID.
  let email: string | null = null;
  try {
    const customerId = typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer?.id;
    if (customerId) {
      const customer = await getStripe().customers.retrieve(customerId);
      if (!('deleted' in customer && customer.deleted)) {
        email = (customer.email || '').toLowerCase().trim() || null;
      }
    }
  } catch (e) {
    console.error('[stripe:subscription.deleted] could not resolve customer email:', e);
  }

  if (!email) {
    console.error(`[stripe:subscription.deleted] NO EMAIL for sub ${subscription.id} — entitlement NOT revoked, revoke by hand`);
    return;
  }

  // 1) KV — the gate that actually decides access. Do this first.
  try {
    await revokeBriefingsAccess(email);
    console.log(`[stripe:subscription.deleted] revoked KV briefings access for ${email}`);
  } catch (e) {
    console.error(`[stripe:subscription.deleted] KV revoke FAILED for ${email}:`, e);
  }

  // 2) Supabase profile flag — the fallback hasBriefingsAccess falls through to.
  try {
    await supabase
      .from('user_profiles')
      .update({ access_briefings: false, updated_at: new Date().toISOString() })
      .eq('email', email);
  } catch (e) {
    console.error(`[stripe:subscription.deleted] user_profiles revoke failed for ${email}:`, e);
  }

  // 3) Notification settings — stops briefing/alert SENDING, separate from access.
  //    paid_status is cleared too: it was stale on 10 of 12 audited accounts and any
  //    segmentation or revenue metric keyed on it was overcounting paying customers.
  try {
    await supabase
      .from('user_notification_settings')
      .update({ briefings_enabled: false, paid_status: false, updated_at: new Date().toISOString() })
      .eq('user_email', email);
  } catch (e) {
    console.error(`[stripe:subscription.deleted] notification settings revoke failed for ${email}:`, e);
  }

  // 4) customer_classifications — the table the BRIEFING CRON builds its audience
  //    from (fetchBriefingEntitlements). Miss this and the user keeps receiving
  //    briefings even after every other flag is off.
  try {
    await supabase
      .from('customer_classifications')
      .update({ briefings_access: 'none', has_active_subscription: false, updated_at: new Date().toISOString() })
      .eq('email', email);
  } catch (e) {
    console.error(`[stripe:subscription.deleted] classification revoke failed for ${email}:`, e);
  }

  console.log(`[stripe:subscription.deleted] entitlement revoked for ${email} (sub ${subscription.id})`);
}

// Extract customer ID from any event
function getCustomerIdFromEvent(event: Stripe.Event): string | null {
  const obj = event.data.object as any;

  if (obj.object === 'customer') {
    return obj.id;
  }

  if (obj.customer) {
    return typeof obj.customer === 'string' ? obj.customer : obj.customer.id;
  }

  return null;
}

// Refresh customer classification after data changes
async function refreshCustomerClassification(supabase: any, customerId: string) {
  // Get customer email
  const { data: customer } = await supabase
    .from('stripe_customers')
    .select('email')
    .eq('id', customerId)
    .single();

  if (!customer?.email) return;

  // Get all charges for this customer
  const { data: charges } = await supabase
    .from('stripe_charges')
    // truncation-ok: scoped to ONE Stripe customer's succeeded live charges, far under the 1,000-row cap.
    .select('*')
    .eq('customer_id', customerId)
    .eq('livemode', true)
    .eq('status', 'succeeded')
    .order('created_at', { ascending: false });

  // Get subscriptions
  const { data: subscriptions } = await supabase
    .from('stripe_subscriptions')
    // truncation-ok: scoped to ONE Stripe customer/subscription — stripe_subscriptions is 409 rows.
    .select('*')
    .eq('customer_id', customerId)
    .eq('livemode', true);

  // Calculate classification
  const classification = classifyCustomer(charges || [], subscriptions || []);

  // PRODUCT-BASED briefing entitlement (2026-08-15). classifyCustomer above
  // recognises only the 2025 bundle PRICE BANDS; every Mindy-line product we
  // sell today falls through it to 'none', which silently stranded 66% of
  // paying customers. Decide briefings from the PRODUCT, not the price, and
  // let it upgrade (never downgrade) what the bands produced.
  const activeSubs = (subscriptions || []).filter(
    (s: any) => s.status === 'active' || s.status === 'trialing',
  );
  for (const charge of charges || []) {
    const grant = briefingGrantForPurchase(charge.description, Number(charge.amount) - Number(charge.amount_refunded || 0));
    if (!grant.earns) continue;
    // A recurring plan only entitles while it is live; lifetime never lapses.
    if (grant.requiresActiveSub && activeSubs.length === 0) continue;
    if (classification.briefingsAccess === 'lifetime') break; // already the best
    classification.briefingsAccess = grant.access;
    // Product-based access is not time-boxed; clear any stale band expiry.
    classification.briefingsExpiry = null;
    if (grant.access === 'lifetime') break;
  }

  // Calculate spend stats
  const totalSpend = (charges || []).reduce((sum: number, c: any) => sum + c.amount - c.amount_refunded, 0);
  const chargeCount = (charges || []).length;
  const firstCharge = charges?.[charges.length - 1];
  const lastCharge = charges?.[0];

  // Check for active subscriptions
  const activeSubscriptions = (subscriptions || []).filter((s: any) =>
    s.status === 'active' || s.status === 'trialing'
  );

  // Extract products from descriptions
  const products = extractProductNames(charges || []);

  // Upsert classification
  await supabase.from('customer_classifications').upsert({
    email: customer.email.toLowerCase(),
    customer_id: customerId,
    classification: classification.type,
    briefings_access: classification.briefingsAccess,
    briefings_expiry: classification.briefingsExpiry,
    bundle_tier: classification.bundleTier,
    total_spend: totalSpend,
    charge_count: chargeCount,
    first_charge_at: firstCharge?.created_at,
    last_charge_at: lastCharge?.created_at,
    has_active_subscription: activeSubscriptions.length > 0,
    subscription_type: classification.subscriptionType,
    products_purchased: products,
    classified_at: new Date().toISOString(),
    classification_version: 3,
  });
}

// Classification logic (matches align-treatment-types logic)
function classifyCustomer(charges: any[], subscriptions: any[]) {
  const result = {
    type: 'standalone' as string,
    briefingsAccess: 'none' as string,
    briefingsExpiry: null as string | null,
    bundleTier: null as string | null,
    subscriptionType: null as string | null,
  };

  // Filter out test/refunded charges
  const validCharges = charges.filter(c =>
    c.status === 'succeeded' &&
    c.amount > c.amount_refunded &&
    c.livemode === true
  );

  // Check for Inner Circle ($1500 recurring)
  const innerCircleCharges = validCharges.filter(c => {
    const amount = c.amount;
    const desc = (c.description || '').toLowerCase();
    const hasInvoice = !!c.invoice_id;
    return amount >= 149700 && amount <= 150300 &&
           hasInvoice &&
           (desc.includes('subscription') || desc.includes('inner circle'));
  });

  if (innerCircleCharges.length > 0) {
    // Check if still active
    const hasActiveInnerCircle = subscriptions.some(s =>
      (s.status === 'active' || s.status === 'trialing') &&
      s.plan_amount >= 149700 && s.plan_amount <= 150300
    );

    if (hasActiveInnerCircle) {
      result.type = 'inner_circle_active';
      result.briefingsAccess = 'lifetime';
      result.subscriptionType = 'inner_circle';
      return result;
    } else {
      result.type = 'inner_circle_churned';
      result.briefingsAccess = 'lifetime';
      result.subscriptionType = 'inner_circle';
      return result;
    }
  }

  // Check for Ultimate Bundle ($1497 one-time)
  const ultimateCharges = validCharges.filter(c => {
    const amount = c.amount;
    const desc = (c.description || '').toLowerCase();
    const noInvoice = !c.invoice_id;
    return amount >= 149600 && amount <= 149800 && noInvoice;
  });

  if (ultimateCharges.length > 0) {
    result.type = 'ultimate_giant';
    result.briefingsAccess = 'lifetime';
    result.bundleTier = 'Ultimate Bundle';
    return result;
  }

  // Check for Pro Giant Bundle ($997)
  const proGiantCharges = validCharges.filter(c => {
    const amount = c.amount;
    return amount >= 99600 && amount <= 99800;
  });

  if (proGiantCharges.length > 0) {
    result.type = 'pro_giant';
    result.briefingsAccess = '1_year';
    result.bundleTier = 'Pro Giant Bundle';
    // Set expiry to 1 year from purchase
    const purchaseDate = new Date(proGiantCharges[0].created_at);
    purchaseDate.setFullYear(purchaseDate.getFullYear() + 1);
    result.briefingsExpiry = purchaseDate.toISOString();
    return result;
  }

  // Check for Pro Member subscription ($52/month)
  const proMemberSub = subscriptions.find(s =>
    s.plan_amount >= 5100 && s.plan_amount <= 5300 &&
    s.plan_interval === 'month'
  );

  if (proMemberSub) {
    if (proMemberSub.status === 'active' || proMemberSub.status === 'trialing') {
      result.type = 'pro_member_active';
      result.briefingsAccess = 'subscription';
      result.subscriptionType = 'pro_member';
    } else {
      result.type = 'pro_member_churned';
      result.briefingsAccess = 'none';
      result.subscriptionType = 'pro_member';
    }
    return result;
  }

  // Check for MI subscription ($49/month)
  const miSub = subscriptions.find(s =>
    s.plan_amount >= 4800 && s.plan_amount <= 5000 &&
    s.plan_interval === 'month'
  );

  if (miSub) {
    if (miSub.status === 'active' || miSub.status === 'trialing') {
      result.type = 'mi_subscription';
      result.briefingsAccess = 'subscription';
      result.subscriptionType = 'mi';
    }
    return result;
  }

  // Check for Starter Bundle ($297)
  const starterCharges = validCharges.filter(c => {
    const amount = c.amount;
    return amount >= 29600 && amount <= 29800;
  });

  if (starterCharges.length > 0) {
    result.type = 'starter';
    result.bundleTier = 'Starter Bundle';
    result.briefingsAccess = 'none';
    return result;
  }

  // Default: standalone (other purchases) or free
  if (validCharges.length > 0) {
    result.type = 'standalone';
  } else {
    result.type = 'free';
  }

  return result;
}

// Extract product names from charge descriptions
function extractProductNames(charges: any[]): string[] {
  const products = new Set<string>();

  for (const charge of charges) {
    const desc = charge.description || '';

    // Match common product names
    if (desc.toLowerCase().includes('ultimate')) products.add('Ultimate Bundle');
    if (desc.toLowerCase().includes('pro giant')) products.add('Pro Giant Bundle');
    if (desc.toLowerCase().includes('starter')) products.add('Starter Bundle');
    if (desc.toLowerCase().includes('inner circle')) products.add('Inner Circle');
    if (desc.toLowerCase().includes('market intelligence') || desc.toLowerCase().includes('market assassin')) {
      products.add('Market Intelligence');
    }
    if (desc.toLowerCase().includes('content generator')) products.add('Content Generator');
    if (desc.toLowerCase().includes('contractor database')) products.add('Contractor Database');
    if (desc.toLowerCase().includes('recompete')) products.add('Recompete Tracker');
  }

  return Array.from(products);
}
