import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { kv } from '@vercel/kv';
import { handleMcpCreditTopup } from '@/lib/mcp/stripe-topup';
import { clearPendingAutoRechargeAttempt, handleAutoRechargeSetup, MCP_AUTORECHARGE_PI_TYPE } from '@/lib/mcp/autorecharge';
import { sendCreditReceiptEmail } from '@/lib/mcp/credit-emails';
import { applyCreditOnce } from '@/lib/mcp/credits';
import { creditsForPackage, subscriptionGrantForPriceId } from '@/lib/mcp/packages';
import { ADDON_CHECKOUT_SOURCE } from '@/lib/billing/pro-addon-checkout';
import {
  sendLicenseKeyEmail,
  sendOpportunityHunterProEmail,
  sendDatabaseAccessEmail,
  sendAccessCodeEmail,
  sendContentReaperEmail,
  sendRecompeteEmail,
  sendBundleEmail,
  sendFHCWelcomeEmail,
  sendMindyFHCBonusEmail,
  sendAlertProWelcomeEmail,
  sendMarketIntelligenceWelcomeEmail,
} from '@/lib/send-email';
import { getOrCreateProfile, updateAccessFlags } from '@/lib/supabase/user-profiles';
import { recordAccessGrant } from '@/lib/access/grant-audit';
import { grantBriefingsAccess, revokeBriefingsAccessBothSides } from '@/lib/briefings/access';
import { endAppAccessIfNoOtherSource, isMembershipProSubscription, isMindyAppSubscription, isTerminalStatus } from '@/lib/billing/app-subscription-end';
import {
  MEMBERSHIP_GRANT_ACTOR, MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, claimMembershipWelcome, membershipGrandfatherStatus,
  membershipWelcomeKey, planMembershipProCredits, planMembershipProEnd,
  planMembershipProGrant, readProState, type ProState,
} from '@/lib/billing/membership-pro';
import { isAlertProSubscription as isAlertProSub, isFhcSubscription, planAlertProAccessEnd, planFhcAccessEnd, type PurchaseRow } from '@/lib/billing/fhc-subscription-end';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert } from '@/lib/ops-alert-dedup';
import { alertRevocationIncomplete } from '@/lib/billing/revocation-incomplete-alert';
import { recordDeferredCancellation, resolveDeferredCancellation, type DeferredStoreKv } from '@/lib/billing/deferred-cancellations';
import { detectDuplicateTrial, withCheckTimeout } from '@/lib/billing/duplicate-trial-guard';
import { fetchActivePurchases, listSubscriptionsForPerson } from '@/lib/billing/access-end-sources';
import { ADVOCATE_REGISTRY_UNAVAILABLE, advocateStatus } from '@/lib/mindy/advocate-accounts';
import { ensureNotificationSettings } from '@/lib/onboarding/ensure-notification-settings';
import { grantPaidBriefingClassification } from '@/lib/billing/grant-briefing-classification';
import { growthAgentStripeHook } from '@/lib/growth-agents/stripe-hook';
import { shouldRecordTrialStarted, recordTrialStarted } from '@/lib/signup-events';

// Webhook secrets
const liveWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
const testWebhookSecret = process.env.STRIPE_TEST_WEBHOOK_SECRET || '';

// Supabase admin client
function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

// Lazy-load Stripe
function getStripe(testMode = false) {
  const liveKey = process.env.STRIPE_SECRET_KEY || '';
  const testKey = process.env.STRIPE_TEST_SECRET_KEY || '';
  return new Stripe(testMode ? testKey : liveKey);
}

// Idempotency: completed 2xx events stay in processedEvents; in-flight attempts are tracked
// separately so an overlapping Stripe retry awaits the real outcome (never a premature 200 duplicate).
const processedEvents = new Set<string>();
const inFlightEvents = new Map<string, Promise<{ status: number; body: string; contentType: string }>>();

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');

  console.log('Webhook received, signature present:', !!signature);
  console.log('Live secret configured:', !!liveWebhookSecret);
  console.log('Test secret configured:', !!testWebhookSecret);

  let event: Stripe.Event;
  let isTestMode = false;

  // Verify signature
  try {
    if (!signature) throw new Error('No Stripe signature header');
    const stripe = getStripe(false);
    event = stripe.webhooks.constructEvent(rawBody, signature, liveWebhookSecret);
    console.log('Live signature verified successfully');
  } catch (liveError) {
    console.log('Live signature failed:', liveError instanceof Error ? liveError.message : 'unknown error');
    try {
      if (!signature) throw new Error('No Stripe signature header');
      const stripeTest = getStripe(true);
      event = stripeTest.webhooks.constructEvent(rawBody, signature, testWebhookSecret);
      isTestMode = true;
      console.log('Test signature verified successfully');
    } catch (testError) {
      console.log('Test signature also failed:', testError instanceof Error ? testError.message : 'unknown error');
      try {
        const parsed = JSON.parse(rawBody) as { id?: string; livemode?: boolean };
        if (!parsed.id?.startsWith('evt_')) {
          return NextResponse.json({ error: 'Invalid Stripe event' }, { status: 400 });
        }

        // Stripe uses a different signing secret per webhook endpoint. This
        // legacy endpoint may receive valid events signed with an old endpoint
        // secret, so verify authenticity by retrieving the event from Stripe.
        isTestMode = parsed.livemode === false;
        event = await getStripe(isTestMode).events.retrieve(parsed.id);
        console.log(`Recovered Stripe event ${event.id} via Events API`);
      } catch (retrieveError) {
        console.log('Unable to recover Stripe event:', retrieveError instanceof Error ? retrieveError.message : 'unknown error');
        return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
      }
    }
  }

  // Idempotency
  if (processedEvents.has(event.id)) {
    return NextResponse.json({ received: true, duplicate: true });
  }
  const existingInFlight = inFlightEvents.get(event.id);
  if (existingInFlight) {
    const settled = await existingInFlight;
    return new NextResponse(settled.body, {
      status: settled.status,
      headers: { 'content-type': settled.contentType },
    });
  }

  const work = (async () => {
    const response = await handleVerifiedStripeEvent(event, isTestMode);
    const body = await response.text();
    const contentType = response.headers.get('content-type') || 'application/json';
    if (response.status < 400) {
      processedEvents.add(event.id);
      if (processedEvents.size > 1000) {
        const first = processedEvents.values().next().value;
        if (first) processedEvents.delete(first);
      }
    }
    return { status: response.status, body, contentType };
  })();

  inFlightEvents.set(event.id, work);
  try {
    const settled = await work;
    return new NextResponse(settled.body, {
      status: settled.status,
      headers: { 'content-type': settled.contentType },
    });
  } finally {
    inFlightEvents.delete(event.id);
  }
}

async function handleVerifiedStripeEvent(event: Stripe.Event, isTestMode: boolean): Promise<NextResponse> {
  const stripe = getStripe(isTestMode);
  const supabase = getSupabase();

  console.log(`Stripe webhook: ${event.type} (test: ${isTestMode})`);

  // Growth agents (Phase 1): queue failed-payment recovery, close it on payment, alert a human on cancel clicks.
  // Inert unless GROWTH_AGENT_QUEUE='on'; never throws, so it cannot change a billing outcome.
  if (supabase) await growthAgentStripeHook(event, stripe, supabase);

  // ── ASYNC PAYMENT SETTLED. A delayed payment method (ACH, bank debit, some wallets)
  // completes the checkout session with payment_status 'unpaid' and settles LATER.
  // handleMcpCreditTopup correctly refuses to grant on that unpaid event — which would
  // STRAND a customer who genuinely pays if this follow-up were not wired. Stripe sends
  // async_payment_succeeded when the money actually arrives; routing it through the SAME
  // handler grants exactly once, because applyCreditOnce is keyed on session.id.
  // Removing this handler without also removing the unpaid refusal loses real payments.
  if (event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object as Stripe.Checkout.Session;
    const mcpTopup = await handleMcpCreditTopup(session);
    if (mcpTopup.handled) {
      console.log(`[stripe-webhook] async payment settled for ${session.id}:`, mcpTopup);
      return NextResponse.json({ received: true, mcp_topup: mcpTopup, via: 'async_payment_succeeded' });
    }
  }

  // An async payment that FAILED grants nothing — logged so a customer who believes they
  // paid can be told what actually happened rather than being met with silence.
  if (event.type === 'checkout.session.async_payment_failed') {
    const session = event.data.object as Stripe.Checkout.Session;
    console.error(`[stripe-webhook] async payment FAILED for session ${session.id} — no credits granted.`);
    return NextResponse.json({ received: true, async_payment_failed: session.id });
  }

  // Handle checkout.session.completed
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;

    // MCP credit top-up? Handle + return early — it's a credit purchase, not a
    // tier/bundle. Idempotent by session id, so safe if a second webhook also fires.
    const mcpTopup = await handleMcpCreditTopup(session);
    if (mcpTopup.handled) {
      return NextResponse.json({ received: true, mcp_topup: mcpTopup });
    }

    // MCP auto-recharge CARD SAVE (setup-mode Checkout)? Persist the customer +
    // payment method so future off-session refills can charge it. Return early.
    if (session.mode === 'setup' || session.metadata?.type === 'mcp_autorecharge_setup') {
      const handled = await handleAutoRechargeSetup(session);
      if (handled) return NextResponse.json({ received: true, mcp_autorecharge_setup: true });
    }

    let tier = session.metadata?.tier;
    const bundle = session.metadata?.bundle;
    const email = session.customer_details?.email || session.customer_email;

    if (!email) {
      return NextResponse.json({ error: 'No email' }, { status: 400 });
    }

    console.log(`Checkout completed: ${email}, tier: ${tier}, bundle: ${bundle}`);

    // Duplicate free trial? (The same email already has an older live Mindy app subscription.) FLAG it for the admin
    // team and process the checkout as normal. Never cancel, link or merge: we cannot know which subscription the
    // person wants to keep (Eric, 2026-11-30), and different emails are separate customers. Fails safe: a lookup error
    // is logged and the checkout proceeds.
    // Typed by assertion: it is assigned inside the closure below, which control-flow narrowing cannot see.
    let checkoutSub = null as Stripe.Subscription | null;
    if (session.mode === 'subscription' && session.subscription) {
      try {
        const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
        // Bounded: the whole lookup (retrieve + every customer/subscription list) gets DUPLICATE_TRIAL_CHECK_TIMEOUT_MS.
        const dup = await withCheckTimeout((async () => {
          const newSub = await stripe.subscriptions.retrieve(subId);
          checkoutSub = newSub;
          return detectDuplicateTrial(email, newSub, {
            listSubscriptionsForEmail: (e) => listSubscriptionsForPerson(stripe, { endedSub: newSub, emails: [e] }),
          });
        })());
        if (dup.action === 'duplicate') {
          console.warn(`[stripe-webhook] duplicate trial flagged: ${dup.duplicateId} (original ${dup.originalId}, ${dup.originalStatus})`);
          const alerted = await sendOpsAlert({
            subject: 'Duplicate Mindy trial on one email: nothing cancelled, admin team to confirm which to keep',
            html: `<p>${email} started trial subscription ${dup.duplicateId} while ${dup.originalId} (${dup.originalStatus}) is still live on the same email. Both will charge when their trials end unless one is cancelled.</p><p>Nothing was cancelled. Ask the person which subscription to keep, then cancel the other in Stripe by hand.</p><p>Event: ${event.id}</p>`,
            alertKey: 'stripe_webhook_duplicate_trial',
            // A Stripe retry of the same event must not alert twice.
            dedupe: { key: 'stripe_webhook_duplicate_trial', fingerprint: dup.duplicateId },
          }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
          // The checkout must still succeed, so a failed post is logged loudly (and sendOpsAlert records the outcome in
          // the alert fires log) rather than failing the webhook, which Stripe would retry into a second grant.
          if (!alerted.ok) console.error(`[stripe-webhook] DUPLICATE TRIAL NOT ALERTED: ${dup.duplicateId} (original ${dup.originalId}): ${alerted.error ?? 'unknown'}`);
        } else if (dup.action === 'check_failed') {
          console.error('[stripe-webhook] duplicate-trial check failed (processing normally):', dup.detail);
        }
      } catch (dupErr) {
        console.error('[stripe-webhook] duplicate-trial check threw (processing normally):', dupErr);
      }
    }

    // trial_started — the bottom of the free→trial funnels (scorecard levers 9 & 10), the top of trial→paid.
    // Every Mindy Pro/Team trial starts through a subscription Checkout, so this is where it is counted. It sits
    // BEFORE the purchase dedupe below, so a Stripe redelivery reaches it too; the recorder is idempotent on the
    // subscription id (one row per trial) and never throws. Non-fatal: it never changes the billing outcome.
    // Test-mode events (test signing secret, or livemode === false) are skipped so test checkouts never
    // land in the production funnel (signup_events has no live/test column).
    if (!isTestMode && event.livemode !== false && session.mode === 'subscription' && session.subscription) {
      try {
        const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
        const sub = checkoutSub ?? await stripe.subscriptions.retrieve(subId);
        if (isMindyAppSubscription(sub) && shouldRecordTrialStarted(sub)) {
          const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null;
          await recordTrialStarted(
            { email, subscriptionId: sub.id, customerId, trialStart: sub.trial_start, trialEnd: sub.trial_end, source: 'stripe_checkout' },
            supabase ? { db: supabase } : {},
          );
        }
      } catch (trialEventErr) {
        console.error('[stripe-webhook] trial_started event failed (non-fatal):', trialEventErr);
      }
    }

    // Get line items for product_id
    const lineItems = await stripe.checkout.sessions.listLineItems(session.id);
    const productId = lineItems.data[0]?.price?.id || 'unknown';
    const lineItemDescription = lineItems.data[0]?.description || '';
    const normalizedDescription = lineItemDescription.toLowerCase();

    // Payment links for standalone Mindy AI may not inject session metadata.
    // Fall back to the product description so the purchase still grants
    // the right access. Order matters: Team first, then lifetime (before
    // generic briefings/mindy match), then recurring briefings.
    // An MCP credit plan / Pro credit add-on (Entry, Mid, Growth) is credits only: it never infers a
    // Pro/briefings/Team tier from product text or amount, and is never the Coach Mode add-on even when
    // its monthly amount ($99 Entry) equals the Coach price. Credits are granted from the paid invoice.
    const isCreditAddonSession =
      session.metadata?.source === ADDON_CHECKOUT_SOURCE ||
      lineItems.data.some((line) => subscriptionGrantForPriceId(line.price?.id) !== null);

    if (!tier && !bundle && !isCreditAddonSession) {
      // Team price IDs are the MOST reliable signal — they survive link edits and
      // don't depend on payment-link metadata (the annual link ships with none) or
      // an exact description. price.id here is lineItems.data[0].price.id (productId).
      if (productId === 'price_1TZxaaK5zyiZ50PBzhQJ1Pk8') {
        tier = 'team_monthly';
      } else if (productId === 'price_1TZxcAK5zyiZ50PBcBg0ZvoV') {
        tier = 'team_annual';
      } else if (productId === 'price_1Uaz3WK5zyiZ50PBKQY8W1WX') {
        // Team annual $4,027/yr (33% off), 2026-11-12.
        tier = 'team_annual';
      } else if (normalizedDescription.includes('team monthly') || normalizedDescription.includes('team annual')) {
        tier = normalizedDescription.includes('annual') ? 'team_annual' : 'team_monthly';
      } else if (
        normalizedDescription.includes('lifetime') &&
        (normalizedDescription.includes('mindy') ||
          normalizedDescription.includes('briefings') ||
          normalizedDescription.includes('market intelligence') ||
          normalizedDescription.includes('founders'))
      ) {
        tier = 'briefings_lifetime';
      } else if (
        normalizedDescription.includes('market intelligence') ||
        normalizedDescription.includes('daily briefings') ||
        normalizedDescription.includes('mindy ai')
      ) {
        tier = 'briefings';
      }
      // Legacy Ultimate ($1,497) + bootcamp Mindy Lifetime ($2,997) + Founders ($4,997)
      if (!tier && session.amount_total === 149700) {
        tier = 'briefings_lifetime';
      }
      if (!tier && session.amount_total === 299700) {
        tier = 'briefings_lifetime';
      }
      if (!tier && session.amount_total === 499700) {
        tier = 'briefings_lifetime';
      }
      // Team amount fallback — last-resort if a future link uses a new price ID at
      // the same price point ($499/mo, $4,990/yr). Distinct from the lifetime
      // amounts above, so no collision.
      if (!tier && session.amount_total === 49900) {
        tier = 'team_monthly';
      }
      if (!tier && (session.amount_total === 499000 || session.amount_total === 402700)) {
        tier = 'team_annual';
      }

      // Standalone tools bought via payment link. These ship WITHOUT session metadata, so
      // tier stayed undefined, updateAccessFlags returned {}, and (before the profile-gap
      // fix) no profile was created — 28 stranded buyers measured 2026-07-30:
      // Opportunity Hunter Pro (20), Opportunity Scout Pro (5), Federal Contractor
      // Database (3), Recompete Contracts Tracker (3), Market Assassin Standard (1).
      //
      // Matched on DESCRIPTION, not amount: these products have repriced over time
      // ($49 → $497 → $397 across the ledger) and amounts collide between products,
      // whereas the Stripe product description is stable. Ordered most-specific first —
      // "opportunity hunter"/"scout" before any looser match.
      if (!tier) {
        if (
          normalizedDescription.includes('opportunity hunter') ||
          normalizedDescription.includes('opportunity scout')
        ) {
          tier = 'hunter_pro';
        } else if (normalizedDescription.includes('contractor database')) {
          tier = 'contractor_db';
        } else if (normalizedDescription.includes('recompete')) {
          tier = 'recompete';
        } else if (normalizedDescription.includes('market assassin')) {
          tier = normalizedDescription.includes('premium') ? 'assassin_premium' : 'assassin_standard';
        }
      }
    }

    // Coach Mode ADD-ON ($99/mo) — NOT a tier. It's a capability flag on top of Pro,
    // so we detect it separately and set access_coach_addon below WITHOUT touching tier.
    // Matched by description or the $99/mo ($9,900 cents) amount. If a user somehow buys
    // this without Pro, coach-access still gates correctly (they only get the add-on
    // path; the modal explains they need Pro first).
    const isCoachAddon =
      !isCreditAddonSession &&
      (normalizedDescription.includes('coach mode') ||
        normalizedDescription.includes('coach add') ||
        (session.mode === 'subscription' && session.amount_total === 9900));

    // Check if already processed.
    //
    // ⚠️ The `error` here is NOT optional to check. Until 2026-07-30 `purchases` had no
    // `stripe_session_id` column at all, so this lookup errored on every call — and because
    // only `data` was destructured, the error was discarded, `existing` came back undefined,
    // and this early-return NEVER fired. Idempotency was silently absent for months: any
    // Stripe webhook retry re-ran the entire access-grant path below.
    //
    // A lookup failure now fails the webhook (500) so Stripe RETRIES rather than us
    // half-processing a sale we can't dedupe. Silent-continue is what hid the original bug.
    if (supabase) {
      const { data: existing, error: existingError } = await supabase
        .from('purchases')
        .select('id')
        .eq('stripe_session_id', session.id)
        .limit(1);

      if (existingError) {
        console.error(
          `[stripe-webhook] FATAL: cannot check for duplicate session ${session.id} — ${existingError.message}. `
          + `Refusing to process so Stripe retries instead of double-granting.`,
        );
        return NextResponse.json(
          { error: 'purchase dedup check failed', detail: existingError.message },
          { status: 500 },
        );
      }

      if (existing && existing.length > 0) {
        // The PURCHASE is already recorded — do not grant twice. But enrollment is a
        // separate concern and used to be skipped entirely by this return: auto-enroll
        // lives ~180 lines below, so any session that reached here (a Stripe retry, a
        // redelivery, a purchase row written by another path) never got its settings
        // row and the customer was invisible to every send path. Idempotent, so a
        // re-run on an already-enrolled customer just refreshes paid state.
        const email = (session.customer_details?.email || session.customer_email || '').toLowerCase().trim();
        if (email) {
          const stripeCustomerId = typeof session.customer === 'string'
            ? session.customer
            : session.customer?.id || null;
          const enroll = await ensureNotificationSettings(supabase, email, stripeCustomerId);
          if (enroll.outcome === 'failed') {
            console.error(`[stripe-webhook] duplicate-path AUTO-ENROLL FAILED for ${email}: ${enroll.error}`);
          } else if (enroll.outcome === 'created') {
            console.log(`[stripe-webhook] duplicate session, but settings row was MISSING — created for ${email}`);
          }
          const classified = await grantPaidBriefingClassification(supabase, {
            email,
            productName: lineItemDescription,
            amountCents: session.amount_total ?? 0,
            stripeCustomerId,
            hasActiveSubscription: session.mode === 'subscription',
          });
          if (classified.outcome === 'failed') {
            console.error(`[stripe-webhook] duplicate-path classification FAILED for ${email}: ${classified.reason}`);
          }
        }
        console.log('Session already processed, skipping');
        return NextResponse.json({ received: true, duplicate: true });
      }

      // Save purchase
      const purchaseRow = {
        user_email: email.toLowerCase(),
        stripe_session_id: session.id,
        stripe_customer_id: typeof session.customer === 'string' ? session.customer : session.customer?.id,
        product_id: productId,
        product_name: lineItemDescription,
        tier: tier || 'unknown',
        bundle: bundle || null,
        amount_paid: session.amount_total ? session.amount_total / 100 : null,
        status: 'completed',
        metadata: session.metadata,
      };
      const { error: insertError } = await supabase.from('purchases').insert(purchaseRow);

      // A duplicate-key rejection is the unique index doing its job on a Stripe retry —
      // expected, not an error. Anything else means the ledger write is broken and every
      // sale is going unrecorded, which is exactly how the missing-column bug stayed hidden
      // from 2026-05 to 2026-07-30 (28 paying subscribers, ZERO purchases rows, and Stripe
      // showing 21/21 "delivered" because this handler logged and returned 200).
      //
      // Deliberately NOT fatal: the access grant runs below, and a customer getting what
      // they paid for outranks the bookkeeping row. So make it SCREAM instead — a silent
      // console.error is what cost us three months of ledger data.
      if (insertError) {
        const isDuplicate = /duplicate key|already exists|uniq_purchases/i.test(insertError.message || '');
        if (isDuplicate) {
          console.log(`[stripe-webhook] purchase row already exists for ${session.id} (retry) — continuing`);
        } else {
          console.error(
            `[stripe-webhook] 🚨 PURCHASE LEDGER WRITE FAILED for ${email} / ${session.id}: `
            + `${insertError.message}. Access provisioning CONTINUES below, but this sale is NOT `
            + `recorded in purchases — check for schema drift (missing column) before trusting any `
            + `revenue report. Payload keys: ${Object.keys(purchaseRow).join(', ')}`,
          );
        }
      }
    }

    // Cross-site purchase attribution (non-fatal): join the pre-checkout
    // attribution captured by the /checkout hop (client_reference_id) and
    // record this sale in the shared Upstash store so it shows on the unified
    // govcongiants.com /admin/purchases dashboard tagged site="mindy". Wrapped
    // so a tracking hiccup can NEVER block access provisioning below.
    try {
      const { getCheckoutStart, savePurchase } = await import('@/lib/purchase-attribution');
      const attributionId =
        session.client_reference_id || session.metadata?.attribution_id || null;
      const checkoutStart = await getCheckoutStart(attributionId);
      await savePurchase({
        id: session.id,
        event_id: event.id,
        event_type: event.type,
        status: 'paid',
        product_id: checkoutStart?.product_id || productId,
        product_name: checkoutStart?.product_name || lineItemDescription || 'Mindy Purchase',
        product_price: checkoutStart?.product_price,
        amount_cents: session.amount_total ?? checkoutStart?.amount_cents ?? undefined,
        currency: session.currency ?? undefined,
        customer_email: email,
        customer_name: session.customer_details?.name || undefined,
        stripe_checkout_session_id: session.id,
        stripe_customer_id:
          typeof session.customer === 'string' ? session.customer : session.customer?.id,
        attribution_id: attributionId ?? undefined,
        attribution: checkoutStart?.attribution,
        created_at: new Date().toISOString(),
        raw_created: event.created,
      });
    } catch (attrErr) {
      console.error('[stripe-webhook] purchase attribution write failed (non-fatal):', attrErr);
    }

    // Affiliate commission (30% recurring) — non-fatal
    try {
      const { recordAffiliateFromStripePayment } = await import('@/lib/mindy/affiliate-commissions');
      const { getCheckoutStart } = await import('@/lib/purchase-attribution');
      const attributionId =
        session.client_reference_id || session.metadata?.attribution_id || null;
      const checkoutStart = await getCheckoutStart(attributionId);
      const grossCents = session.amount_total ?? checkoutStart?.amount_cents ?? 0;
      if (grossCents > 0 && email) {
        const commission = await recordAffiliateFromStripePayment({
          supabase,
          customerEmail: email,
          grossCents,
          stripeEventId: event.id,
          eventType: 'checkout',
          currency: session.currency ?? undefined,
          productLabel: checkoutStart?.product_name || lineItemDescription,
          partnerCode: checkoutStart?.attribution?.partner_code,
        });
        if (commission) {
          console.log(
            `[stripe-webhook] Affiliate ${commission.commissionPercent}% recorded: `
            + `${commission.partnerCode} +$${(commission.commissionCents / 100).toFixed(2)} `
            + `from ${email}`,
          );
        }
      }
    } catch (affiliateErr) {
      console.error('[stripe-webhook] affiliate commission failed (non-fatal):', affiliateErr);
    }

    // Auto-update access flags (always update, user_id is optional)
    const accessUpdates = await updateAccessFlags(email, tier, bundle);

    // Keep KV in sync with paid briefings entitlement so /briefings access works immediately.
    // Record the grant AFTER the KV write so wrote_kv reflects what actually landed
    // (Adam's 2026-09-08 row stored wrote_kv=false while KV was true).
    let wroteKv = false;
    if (accessUpdates.access_briefings) {
      wroteKv = await grantBriefingsAccess(email);
    }

    // Audit the AUTOMATIC grant. This is the baseline that makes admin_manual rows
    // interpretable: a paid session with a stripe_webhook row here and an admin_manual row
    // minutes later is a provisioning failure caught by hand. A session with NO row here at
    // all means the webhook never reached this point. Either way it is now measurable —
    // which it was not before 2026-07-30.
    await recordAccessGrant({
      email,
      capability: 'briefings',
      source: 'stripe_webhook',
      tier: tier || 'unknown',
      actor: 'stripe',
      reason: `checkout.session.completed — ${lineItemDescription || 'unknown product'}`,
      // Boolean({}) === true, so `Boolean(accessUpdates)` recorded a profile
      // write on EVERY path — including the three where updateAccessFlags
      // returns {} precisely because nothing was written: no Supabase client,
      // an unmapped tier, and a FAILED update. That put rows in access_grants
      // claiming wrote_profile=true for a customer whose access_briefings was
      // false. Success is now an actual verified flag change, never object
      // truthiness. (TASK-STRIPE-DUP-004 scope item 7.)
      wroteProfile: Object.keys(accessUpdates).length > 0,
      wroteKv,
      stripeSessionId: session.id,
      metadata: { event_id: event.id, amount_total: session.amount_total, bundle: bundle || null },
    });

    // Coach Mode add-on ($99/mo): flip the standalone access_coach_addon flag. It's
    // independent of tier (the user stays Pro), so we write it directly rather than
    // through updateAccessFlags' tier→flag map. Non-fatal — a flag-write hiccup must
    // not fail the webhook (Stripe would retry the whole event).
    if (isCoachAddon && supabase) {
      try {
        await supabase
          .from('user_profiles')
          .update({ access_coach_addon: true })
          .eq('email', email);
        console.log(`[stripe-webhook] granted Coach Mode add-on to ${email}`);
      } catch (e) {
        console.error('[stripe-webhook] coach-addon flag write failed (non-fatal):', e);
      }
    }

    // Team purchase: provision the team workspace + migrate the buyer's
    // personal pipeline/contacts/targets into it. updateAccessFlags already
    // set access_team; this creates the actual shared workspace so they land
    // in a team (not their personal one) on next load. Idempotent + non-fatal
    // so a provisioning hiccup never fails the webhook (the /app self-heal and
    // POST /api/app/team/upgrade also call it).
    if (accessUpdates.access_team || tier === 'team_monthly' || tier === 'team_annual') {
      try {
        const { provisionTeamWorkspace } = await import('@/lib/app/workspace');
        await provisionTeamWorkspace(email);
      } catch (provisionErr) {
        console.error('[stripe-webhook] team workspace provisioning failed (non-fatal):', provisionErr);
      }
      // Pooled team credits (tasks/PRD-pooled-team-credits.md): the billing org, the
      // buyer as team_owner, and the credit pool. Idempotent on the subscription id; the
      // invoice.paid path provisions too, whichever event arrives first. Non-fatal: before
      // the migration is applied the columns don't exist, and that is the legacy state.
      const teamSubId = typeof session.subscription === 'string'
        ? session.subscription
        : session.subscription?.id ?? null;
      if (teamSubId) {
        try {
          const { provisionPooledOrg, isPoolSchemaMissing } = await import('@/lib/mcp/team-pools');
          // Team by seats (incl. Mindy Day yearly prices): the seat plan sets the seat limit and
          // shared allowance, exactly as the invoice.paid path does. Without this, a checkout
          // that arrived BEFORE invoice.paid provisioned the classic Team defaults (5 seats),
          // and invoice.paid then found the org and kept them.
          const { pooledOrgOverridesForPriceIds } = await import('@/lib/billing/team-seat-plans');
          try {
            await provisionPooledOrg({
              subscriptionId: teamSubId,
              customerId: typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null,
              ownerEmail: email,
              name: session.customer_details?.name ? `${session.customer_details.name}'s team` : undefined,
              planKey: 'team',
              ...pooledOrgOverridesForPriceIds(lineItems.data.map((li) => li.price?.id)),
            });
          } catch (poolErr) {
            if (!isPoolSchemaMissing(poolErr)) throw poolErr;
          }
        } catch (poolErr) {
          console.error('[stripe-webhook] pooled team org provisioning failed (non-fatal):', poolErr);
        }
      }
    }

    // Get/create profile
    const profile = await getOrCreateProfile(email);
    const customerName = session.customer_details?.name || undefined;
    const productName = lineItems.data[0]?.description || 'GovCon Product';

    // AUTO-ENROLL: create the row that makes this customer reachable.
    // Delegated to ensureNotificationSettings() — it surfaces the DB error instead of
    // discarding it. This block previously did `await ...insert(...)` without reading
    // { error } and then logged "✅ Auto-enrolled" unconditionally, so a failed insert
    // printed a SUCCESS line; 15 paying customers had a checkout session recorded and
    // no settings row. See lib/onboarding/ensure-notification-settings.ts.
    if (supabase) {
      const stripeCustomerId = typeof session.customer === 'string'
        ? session.customer
        : session.customer?.id || null;
      const enroll = await ensureNotificationSettings(supabase, email, stripeCustomerId);
      if (enroll.outcome === 'failed') {
        // LOUD. A stranded payer is invisible to every send path and only surfaces as a
        // refund request, so this must never pass silently again.
        console.error(`[stripe-webhook] AUTO-ENROLL FAILED for ${email}: ${enroll.error}`);
      } else {
        console.log(`✅ Auto-enrolled purchaser in alerts: ${email} (${enroll.outcome}${enroll.needsTargeting ? ', NEEDS TARGETING' : ''})`);
      }
      const classified = await grantPaidBriefingClassification(supabase, {
        email,
        productName: lineItemDescription || productName,
        amountCents: session.amount_total ?? 0,
        stripeCustomerId,
        hasActiveSubscription: session.mode === 'subscription',
      });
      if (classified.outcome === 'failed') {
        console.error(`[stripe-webhook] briefing classification FAILED for ${email}: ${classified.reason}`);
      } else if (classified.outcome === 'upserted') {
        console.log(`[stripe-webhook] briefing classification ${classified.access} for ${email}`);
      }
    }

    // Check if this is an Alert Pro subscription
    const isAlertPro = tier === 'alert_pro' ||
      productName?.toLowerCase().includes('alert pro') ||
      lineItems.data.some(item => (item.price?.product as string) === 'prod_U9rOClXY6MFcRu');

    // Check if this is a Federal Help Center membership
    const isFHCMembership = tier === 'fhc_membership' ||
      productName?.toLowerCase().includes('federal help center') ||
      productName?.toLowerCase().includes('fhc');

    if (isAlertPro) {
      // Alert Pro subscription - set user to daily frequency
      if (supabase) {
        await supabase
          .from('user_notification_settings')
          .update({
            alert_frequency: 'daily',
            subscription_status: 'active',
            updated_at: new Date().toISOString(),
          })
          .eq('user_email', email.toLowerCase());
      }

      // Set KV access for Alert Pro + Opportunity Hunter Pro (Alert Pro includes OH Pro)
      try {
        await kv.set(`alertpro:${email.toLowerCase()}`, 'true');
        await kv.set(`ospro:${email.toLowerCase()}`, 'true');
        console.log(`✅ Alert Pro + OH Pro activated for: ${email}`);
      } catch (kvError) {
        console.error('KV error (non-fatal):', kvError);
      }

      // Also update Supabase access flags for OH Pro
      await updateAccessFlags(email, 'hunter_pro');

      // Send welcome email
      await sendAlertProWelcomeEmail({ to: email, customerName });
    } else if (isFHCMembership) {
      // Grant MA Standard + Alert Pro for FHC members ($99/mo includes Alert Pro as a benefit)
      await updateAccessFlags(email, 'assassin_standard');
      await updateAccessFlags(email, 'hunter_pro'); // Alert Pro includes OH Pro

      // Set KV access for MA + Alert Pro (FHC members get daily alerts as a premium benefit)
      try {
        await kv.set(`ma:${email.toLowerCase()}`, 'true');
        await kv.set(`alertpro:${email.toLowerCase()}`, 'true');
        await kv.set(`ospro:${email.toLowerCase()}`, 'true'); // Alert Pro includes OH Pro
        console.log(`✅ KV access set for FHC member (MA + Alert Pro): ${email}`);
      } catch (kvError) {
        console.error('KV error (non-fatal):', kvError);
      }

      // Set alert frequency to daily for FHC members
      if (supabase) {
        await supabase
          .from('user_notification_settings')
          .upsert({
            user_email: email.toLowerCase(),
            alert_frequency: 'daily',
            subscription_status: 'active',
            is_active: true,
            // FHC grants access_briefings (user-profiles.ts fhc_membership). The column default is
            // false since SEC-5b, so a new row must say true explicitly.
            briefings_enabled: true,
            updated_at: new Date().toISOString(),
          }, {
            onConflict: 'user_email',
          });
      }

      // Send FHC welcome email
      await sendFHCWelcomeEmail({ to: email, customerName });
    } else if (bundle) {
      // Bundle purchase - send bundle email with all tool links
      await sendBundleEmail({ to: email, customerName, bundle });
    } else if (tier === 'hunter_pro') {
      // Opportunity Hunter Pro
      await sendOpportunityHunterProEmail({ to: email, customerName });
    } else if (tier === 'contractor_db') {
      // Federal Contractor Database
      const accessLink = `https://getmindy.ai/contractor-database?email=${encodeURIComponent(email)}`;
      await sendDatabaseAccessEmail({ to: email, customerName, accessLink });
    } else if (tier === 'assassin_standard' || tier === 'assassin_premium' || tier === 'assassin_premium_upgrade') {
      // Market Assassin - use access code email with tutorial
      const accessLink = `https://getmindy.ai/market-assassin?email=${encodeURIComponent(email)}`;
      await sendAccessCodeEmail({
        to: email,
        companyName: customerName,
        accessCode: profile?.license_key || 'See email for access',
        accessLink,
      });
    } else if (tier === 'content_standard' || tier === 'content_full_fix' || tier === 'content_full_fix_upgrade') {
      // Content Reaper
      const contentTier = (tier === 'content_full_fix' || tier === 'content_full_fix_upgrade') ? 'full_fix' : 'standard';
      await sendContentReaperEmail({ to: email, customerName, tier: contentTier });
    } else if (tier === 'recompete') {
      // Recompete Tracker
      await sendRecompeteEmail({ to: email, customerName });
    } else if (
      tier === 'briefings' ||
      tier === 'briefings_monthly' ||
      tier === 'briefings_annual' ||
      tier === 'briefings_lifetime' ||
      tier === 'team_monthly' ||
      tier === 'team_annual'
    ) {
      // Team uses the same welcome email as Pro for now — both
      // unlock the same /app surface. A team-specific welcome
      // (with "5 seats included" + "Invite teammates →" link)
      // is a Phase 2 polish; not blocking for v1 launch.
      // A free-trial checkout gets the trial welcome (day 0 of the onboarding sequence: trial end
      // date, first charge, first steps) instead of the generic welcome. Any failure to read the
      // subscription falls back to the generic welcome so nobody gets no email.
      let trialWelcomeSent = false;
      if (session.mode === 'subscription' && session.subscription) {
        try {
          const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
          const sub = await stripe.subscriptions.retrieve(subId);
          if (isMindyAppSubscription(sub)) {
            // Trial users get 500 Mindy credits once (owner 2026-11-18): the monthly grant only
            // counts paid subscriptions. Non-fatal: a failed grant never blocks access or email.
            try {
              const { grantTrialCredits } = await import('@/lib/mcp/trial-credits');
              await grantTrialCredits(sub, email);
            } catch (creditErr) {
              console.error('[stripe-webhook] trial credits grant failed (non-fatal):', creditErr);
            }
            const { trialContextFromSubscription, sendTrialStepEmail, firstNameOf } = await import('@/lib/billing/trial-onboarding-emails');
            const ctx = trialContextFromSubscription(sub, email, firstNameOf(customerName));
            if (ctx) {
              await sendTrialStepEmail(sub.id, 'day0', ctx);
              trialWelcomeSent = true;
            }
          }
        } catch (trialErr) {
          console.error('[stripe-webhook] trial welcome failed; sending the generic welcome:', trialErr);
        }
      }
      if (!trialWelcomeSent) await sendMarketIntelligenceWelcomeEmail({ to: email, customerName });

      // Mindy buyers ALSO get Federal Help Center (coaching + training) included.
      // Record the FHC grant in KV (our source of who has FHC access — they access
      // it directly at federalhelpcenter.com) and send a SEPARATE, Mindy-framed FHC
      // welcome. KV write is unconditional/non-fatal; the email never blocks the flow.
      try {
        await kv.set(`fhc:${email.toLowerCase()}`, 'true');
        console.log(`✅ FHC access flag set for Mindy buyer: ${email}`);
      } catch (kvError) {
        console.error('KV error setting fhc flag (non-fatal):', kvError);
      }
      await sendMindyFHCBonusEmail({ to: email, customerName });
    } else if (profile?.license_key) {
      // Fallback to generic license key email
      await sendLicenseKeyEmail({
        to: email,
        customerName,
        licenseKey: profile.license_key,
        productName,
      });
    }

    console.log(`✅ Purchase processed: ${email}, tier: ${tier}, bundle: ${bundle}`);

    return NextResponse.json({
      received: true,
      email,
      tier,
      bundle,
      isFHCMembership,
    });
  }

  // MCP auto-recharge off-session charge — BACKSTOP grant. The engine
  // (maybeAutoRecharge) already grants synchronously via applyCreditOnce(pi.id) after
  // it confirms the PaymentIntent; this webhook grants the SAME key, so it's a no-op
  // duplicate in the normal path but rescues the rare case where the engine's process
  // died after the charge but before the grant. Idempotent by PaymentIntent id.
  if (event.type === 'payment_intent.succeeded') {
    const pi = event.data.object as Stripe.PaymentIntent;
    const meta = (pi.metadata || {}) as Record<string, string>;
    if (meta.type === MCP_AUTORECHARGE_PI_TYPE && meta.user_email) {
      const credits = creditsForPackage(meta.package) ?? (Number(meta.credits) || 0);
      if (credits > 0) {
        const { applied, newBalance } = await applyCreditOnce(pi.id, meta.user_email, credits, 'auto_recharge');
        if (meta.attempt_id) {
          await clearPendingAutoRechargeAttempt(meta.user_email, meta.attempt_id);
        }
        console.log(`[mcp:autorecharge] webhook backstop ${meta.user_email} pi=${pi.id} applied=${applied} balance=${newBalance}`);
        // Only fires here in the rare case the engine died after charge before grant —
        // then the engine's receipt never sent, so the backstop covers it. Normal path:
        // engine already applied → applied=false here → no duplicate.
        if (applied) {
          await sendCreditReceiptEmail({
            email: meta.user_email,
            kind: 'auto_recharge',
            credits,
            newBalance,
            amountUsd: typeof pi.amount === 'number' ? pi.amount / 100 : null,
            reference: pi.id,
          });
        }
      }
      return NextResponse.json({ received: true, mcp_autorecharge: true });
    }
    // Not an auto-recharge PI → fall through (nothing else handles this event today).
    return NextResponse.json({ received: true });
  }

  // Recurring affiliate commission on subscription renewals (not first checkout —
  // checkout.session.completed already records the initial payment).
  if (event.type === 'invoice.paid') {
    const invoice = event.data.object as Stripe.Invoice;

    // Keep the subscription mirror current NOW (the first invoice.paid is how a new
    // subscription announces itself here). The payer reads the mirror to let a pooled
    // team spend; waiting for the daily sync left new pools unusable for up to a day.
    try {
      const { subscriptionIdFromInvoice } = await import('@/lib/mcp/team-pools');
      const subId = subscriptionIdFromInvoice(invoice);
      if (subId) {
        const { mirrorSubscription } = await import('@/lib/stripe/subscription-mirror');
        const m = await mirrorSubscription(subId);
        if (!m.ok) console.error('[stripe-webhook] subscription mirror failed (non-fatal):', m);
        // A renewal moves the briefings stamp to the new period end (live-subscription-stamp.ts).
        else await refreshStampAfterMirror(typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id);
      }
    } catch (mirrorErr) {
      console.error('[stripe-webhook] subscription mirror failed (non-fatal):', mirrorErr);
    }

    // MCP annual subscription credit grant — runs on BOTH the initial charge
    // (subscription_create) and each renewal (subscription_cycle), so it must be
    // BEFORE the subscription_create early-return below. Idempotent by invoice id;
    // handled=false for any non-MCP invoice so nothing else is affected.
    try {
      const { handleMcpSubscriptionInvoice } = await import('@/lib/mcp/stripe-subscription');
      const sub = await handleMcpSubscriptionInvoice(invoice);
      if (sub.handled) console.log('[stripe-webhook] MCP subscription invoice:', sub);
    } catch (mcpSubErr) {
      console.error('[stripe-webhook] MCP subscription grant failed (non-fatal):', mcpSubErr);
    }

    // App-tier (Pro/Team) MCP allowance. Same placement + same reasoning as the
    // MCP-plan grant above: BEFORE the subscription_create early-return, so the
    // FIRST invoice grants too. Until this existed the only grant path was the
    // monthly cron (0 9 1 * *), so a subscriber who paid on the 2nd waited ~30
    // days for credits they were already paying for — 9 of 26 paying Pro subs
    // were sitting at zero on 2026-07-30 for exactly this reason.
    // Idempotent on the cron's own key (pro:<email>:<YYYY-MM>), so the two paths
    // can never double-grant in the same month.
    try {
      const { handleAppTierSubscriptionInvoice } = await import('@/lib/mcp/app-tier-subscription');
      const tierGrant = await handleAppTierSubscriptionInvoice(invoice);
      if (tierGrant.handled) console.log('[stripe-webhook] app-tier subscription invoice:', tierGrant);
    } catch (tierErr) {
      console.error('[stripe-webhook] app-tier credit grant failed (non-fatal):', tierErr);
    }

    // $99 Pro Member plan → Mindy Pro (membership-pro.ts). On the first AND every renewal invoice, so current
    // members pick it up at their next charge. GRANDFATHERED (pre-cutoff) memberships only, owner 2026-12-04.
    // The full Pro package, like a $149 subscriber (owner 2026-12-04):
    // app access, the monthly MCP allowance, and the normal Pro welcome once on the below-Pro → Pro grant. Non-fatal.
    try {
      const { subscriptionIdFromInvoice } = await import('@/lib/mcp/team-pools');
      const memSubId = subscriptionIdFromInvoice(invoice);
      // Unknown amount is not $0: only a known, positive amount counts as a paid membership invoice.
      const memPaidCents = typeof invoice.amount_paid === 'number' ? invoice.amount_paid : null;
      if (memSubId && memPaidCents !== null && memPaidCents > 0) {
        const memSub = await stripe.subscriptions.retrieve(memSubId);
        if (isMembershipProSubscription(memSub)) {
          const memCustId = typeof memSub.customer === 'string' ? memSub.customer : memSub.customer.id;
          const memCust = await stripe.customers.retrieve(memCustId);
          const memEmail = !memCust.deleted && memCust.email ? memCust.email.toLowerCase().trim() : null;
          const { applyMemberGrant } = await import('@/lib/admin/member-grants');
          // Strict read: a failed profile or KV read is UNKNOWN and never grants (review on #2881).
          const proState: ProState = memEmail
            ? await readProState(memEmail, {
                async readProfile(e) {
                  if (!supabase) throw new Error('supabase not configured');
                  const { data, error } = await supabase.from('user_profiles')
                    .select('access_briefings, access_team').eq('email', e).maybeSingle();
                  if (error) throw new Error(error.message);
                  return data as { access_briefings?: boolean | null; access_team?: boolean | null } | null;
                },
                readBriefingsKv: (e) => kv.get(`briefings:${e}`),
              })
            : 'unknown';
          // Owner 2026-12-04: only EXISTING members (subscription created before MEMBERSHIP_PRO_GRANDFATHER_CUTOFF) get
          // Pro / welcome / credits. A new membership (a re-subscribe included) gets nothing; unreadable is never a yes.
          const grandfather = membershipGrandfatherStatus(memSub);
          if (grandfather === 'unknown') {
            const delivery = await sendOpsAlert({
              subject: 'Pro Member paid, but the membership start date could not be read: Pro NOT granted, needs review',
              html: `<p>A $99 Pro Member invoice (${invoice.id}, subscription ${memSubId}) was paid by ${memEmail ?? 'an unknown email'}, but the subscription's created date could not be read, so it could not be checked against the grandfather cutoff (${MEMBERSHIP_PRO_GRANDFATHER_CUTOFF}). Nothing was granted. Grant by hand only if this membership existed before the cutoff.</p><p>Event: ${event.id}</p>`,
              alertKey: 'stripe_webhook_membership_grandfather_unknown',
            }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
            if (!delivery?.ok) console.error('[stripe-webhook] membership grandfather-unknown alert NOT delivered:', memSubId, delivery);
          }
          const decision = planMembershipProGrant({
            email: memEmail, isMembership: true, grandfather, amountPaidCents: memPaidCents, proState, subStatus: memSub.status,
          });
          if (decision.action === 'skip' && decision.reason === 'status_unknown' && memEmail) {
            const delivery = await sendOpsAlert({
              subject: 'Pro Member paid, but their current Mindy access could not be read: Pro NOT granted, needs review',
              html: `<p>A $99 Pro Member invoice (${invoice.id}, subscription ${memSubId}) was paid by ${memEmail}, but the profile or KV read failed, so Mindy Pro was not granted (unknown is not "free"). Grant by hand if they do not already have Pro.</p><p>Event: ${event.id}</p>`,
              alertKey: 'stripe_webhook_membership_status_unknown',
            }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
            if (!delivery?.ok) console.error('[stripe-webhook] membership status-unknown alert NOT delivered:', memEmail, delivery);
          }
          if (decision.action === 'grant' && memEmail) {
            // The normal Pro welcome, once: only on this below-Pro → Pro grant, and only on this subscription's
            // first claim (a replayed or concurrent invoice cannot send it twice).
            const sendWelcome = await claimMembershipWelcome(memSubId, (k) => kv.set(k, 1, { nx: true, ex: 400 * 86400 }));
            const g = await applyMemberGrant({
              targetEmail: memEmail, actorEmail: MEMBERSHIP_GRANT_ACTOR, tier: 'pro', action: 'grant', sendWelcome,
              customerName: !memCust.deleted ? memCust.name || undefined : undefined,
              grantSource: 'stripe', note: `$99 Pro Member plan ${memSubId} (invoice ${invoice.id})`, accessSource: 'membership',
            });
            console.log(`[stripe-webhook] membership Pro grant for ${memEmail}:`, g.success ? 'granted' : g.error, `welcome=${g.welcomeEmailSent}`);
            // A failed grant sent no welcome: release the claim so the retry / next invoice that grants can send it.
            if (!g.success && sendWelcome) await kv.del(membershipWelcomeKey(memSubId)).catch(() => undefined);
            if (g.success) {
              await recordAccessGrant({
                email: memEmail, capability: 'briefings', action: 'grant', source: 'stripe_webhook', tier: 'briefings',
                actor: MEMBERSHIP_GRANT_ACTOR, reason: `invoice.paid — $99 Pro Member plan ${memSubId}`, wroteKv: true, wroteProfile: true,
                metadata: { event_id: event.id, invoice_id: invoice.id, subscription_id: memSubId, via: 'membership' },
              }).catch((e: unknown) => console.error('[stripe-webhook] membership grant audit failed (non-fatal):', e));
            }
          } else {
            console.log(`[stripe-webhook] membership Pro grant skipped (${decision.action === 'skip' ? decision.reason : ''}) for ${memEmail ?? memSubId}`);
          }

          // This month's Pro MCP allowance, exactly as a $149 Pro invoice gets it (owner 2026-12-04): independent of
          // the Pro state above, same key `pro:<email>:<YYYY-MM>` as the $149 path and the daily cron, so a renewal
          // or replay in the same month never grants twice. Its own try: a credit failure never undoes access.
          const creditPlan = planMembershipProCredits({
            email: memEmail, isMembership: true, grandfather, amountPaidCents: memPaidCents, subStatus: memSub.status,
          });
          if (creditPlan.action === 'grant' && memEmail) {
            try {
              const { handleMembershipProInvoice } = await import('@/lib/mcp/app-tier-subscription');
              const c = await handleMembershipProInvoice(invoice, memEmail);
              console.log(`[stripe-webhook] membership Pro allowance for ${memEmail}:`, c);
            } catch (credErr) {
              console.error('[stripe-webhook] membership Pro allowance failed (non-fatal; the daily cron self-heals):', credErr);
            }
          } else {
            console.log(`[stripe-webhook] membership Pro allowance skipped (${creditPlan.action === 'skip' ? creditPlan.reason : ''}) for ${memEmail ?? memSubId}`);
          }
        }
      }
    } catch (memErr) {
      console.error('[stripe-webhook] membership Pro grant failed (non-fatal):', memErr);
    }

    // "Upgrade now, get +500 credits": the bonus for ending a trial early is granted ONLY here,
    // from the PAID invoice (never from the endpoint that ended the trial). Keyed per
    // subscription, so a redelivery or a later renewal on the same subscription is a no-op.
    // Unlike the grants above, a failure returns 500 so Stripe retries: every step before this
    // point is idempotent, and a swallowed failure would silently lose a bonus we promised.
    try {
      const { handleTrialUpgradeBonusInvoice } = await import('@/lib/mcp/trial-upgrade-bonus');
      const bonus = await handleTrialUpgradeBonusInvoice(invoice);
      if (bonus.handled) console.log('[stripe-webhook] trial upgrade bonus:', bonus);
    } catch (bonusErr) {
      console.error('[stripe-webhook] trial upgrade bonus failed (will retry):', bonusErr);
      return NextResponse.json({ error: 'trial_upgrade_bonus_failed' }, { status: 500 });
    }

    if (invoice.billing_reason === 'subscription_create') {
      return NextResponse.json({ received: true, action: 'invoice_skipped_initial' });
    }

    const grossCents = invoice.amount_paid ?? 0;
    let email = invoice.customer_email || null;
    if (!email && invoice.customer) {
      const customerId = typeof invoice.customer === 'string'
        ? invoice.customer
        : invoice.customer.id;
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted) email = customer.email;
    }

    // "Mindy Teams Lifetime" is sold on a manual invoice: no checkout session, so this is the ONLY
    // place it can be provisioned. Before this, the buyer got Pro (lifetime classification) and
    // could not invite a teammate (src/lib/billing/lifetime-team.ts). Every step is idempotent
    // (flags set to true, workspace provisioning re-runs safely), so a failure returns 500 and
    // Stripe retries rather than silently losing a $6,000 entitlement.
    const { invoiceGrantsLifetimeTeam, teamLifetimeAction, TEAM_LIFETIME_TIER } = await import('@/lib/billing/lifetime-team');
    if (invoiceGrantsLifetimeTeam(invoice)) {
      // A failing $6,000 entitlement must reach a person before Stripe stops retrying (Reviewer A on #2826). Deduped
      // per invoice, so every retry of the same event does not post again.
      const alertTeamLifetimeFailure = async (why: string) => {
        const r = await sendOpsAlert({
          subject: 'Teams Lifetime paid but Team access NOT granted: Stripe is retrying, needs a person',
          html: `<p>Invoice ${invoice.id} paid for Mindy Teams Lifetime, but the grant failed: ${why}.</p><p>Stripe will retry this event; grant Team access by hand if retries keep failing.</p><p>Event: ${event.id}</p>`,
          alertKey: 'stripe_webhook_team_lifetime_grant_failed',
          dedupe: { key: 'stripe_webhook_team_lifetime_grant_failed', fingerprint: invoice.id },
        }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
        if (!r.ok) console.error(`[stripe-webhook] Teams Lifetime failure alert NOT delivered for ${invoice.id}: ${r.error ?? 'unknown'}`);
      };
      if (!email) {
        console.error('[stripe-webhook] Teams Lifetime invoice has no customer email (will retry):', invoice.id);
        await alertTeamLifetimeFailure('no customer email on the invoice');
        return NextResponse.json({ error: 'team_lifetime_no_email' }, { status: 500 });
      }
      // Already has Team (manual grant or an earlier delivery)? Do nothing: no rewrite, no duplicate audit row.
      // A profile READ error leaves existingProfile null and falls through to the grant: its writes are true-only, so
      // the worst case is one extra audit row, never a downgrade or a lost entitlement.
      const { data: existingProfile } = supabase
        ? await supabase.from('user_profiles').select('access_team, access_briefings').eq('email', email.toLowerCase().trim()).maybeSingle()
        : { data: null };
      if (teamLifetimeAction(existingProfile as { access_team?: boolean; access_briefings?: boolean } | null) === 'already_has_team') {
        console.log(`[stripe-webhook] Teams Lifetime ${invoice.id}: account already has Team; nothing written`);
      } else {
        const teamUpdates = await updateAccessFlags(email, TEAM_LIFETIME_TIER);
        if (!teamUpdates.access_team) {
          console.error('[stripe-webhook] Teams Lifetime access_team write failed (will retry):', email, invoice.id);
          await alertTeamLifetimeFailure(`access_team was not written for ${email}`);
          return NextResponse.json({ error: 'team_lifetime_grant_failed' }, { status: 500 });
        }
        const wroteKv = teamUpdates.access_briefings ? await grantBriefingsAccess(email) : false;
        await recordAccessGrant({
          email,
          capability: 'team',
          source: 'stripe_webhook',
          tier: TEAM_LIFETIME_TIER,
          actor: 'stripe',
          reason: `invoice.paid — ${invoice.lines?.data?.[0]?.description || 'Mindy Teams Lifetime'}`,
          wroteProfile: true,
          wroteKv,
          metadata: { event_id: event.id, invoice_id: invoice.id, amount_paid: invoice.amount_paid },
        });
        try {
          const { provisionTeamWorkspace } = await import('@/lib/app/workspace');
          await provisionTeamWorkspace(email);
        } catch (provisionErr) {
          // Non-fatal, same as the checkout path: POST /api/app/team/upgrade self-heals the workspace.
          console.error('[stripe-webhook] Teams Lifetime workspace provisioning failed (non-fatal):', provisionErr);
        }
        console.log(`[stripe-webhook] granted Teams Lifetime (team) to ${email} from ${invoice.id}`);
      }
    }

    if (grossCents > 0 && email) {
      try {
        const { recordAffiliateFromStripePayment } = await import('@/lib/mindy/affiliate-commissions');
        const line = invoice.lines?.data?.[0];
        await recordAffiliateFromStripePayment({
          supabase,
          customerEmail: email,
          grossCents,
          stripeEventId: event.id,
          eventType: 'invoice',
          currency: invoice.currency ?? undefined,
          productLabel: line?.description || undefined,
        });
      } catch (affiliateErr) {
        console.error('[stripe-webhook] invoice affiliate commission failed (non-fatal):', affiliateErr);
      }
    }

    return NextResponse.json({ received: true, action: 'invoice_paid' });
  }

  // Trial ends in 3 days → Mindy sends the reminder itself (not Stripe), via sendEmail().
  // A send failure returns 500 so Stripe retries; a repeat delivery is deduped in KV.
  if (event.type === 'customer.subscription.trial_will_end') {
    const subscription = event.data.object as Stripe.Subscription;
    if (!subscription.trial_end || subscription.status !== 'trialing') {
      return NextResponse.json({ received: true, action: 'trial_reminder_skipped' });
    }
    const customer = await stripe.customers.retrieve(subscription.customer as string);
    const email = !customer.deleted ? customer.email : null;
    // Pro + credit add-on (2026-11-23): read the Pro/Team item for label/interval and sum every
    // item for the pre-charge disclosure amount. Unknown total stays null (never coerced to 0).
    const { primaryItem, subscriptionTotalCents } = await import('@/lib/billing/subscription-items');
    const item = primaryItem(subscription);
    const totalCents = subscriptionTotalCents(subscription);
    const amount = typeof totalCents === 'number' ? totalCents / 100 : null;
    if (!email || amount === null || !(amount > 0)) {
      console.error('[stripe-webhook] trial_will_end: no email or price on', subscription.id);
      return NextResponse.json({ received: true, action: 'trial_reminder_missing_data' });
    }
    const { sendTrialReminderEmail, trialPlanLabel } = await import('@/lib/billing/trial-reminder-email');
    // What Mindy found during the trial (null on any read failure → the plain reminder).
    let found = null;
    if (supabase && subscription.trial_start) {
      const { readTrialFound } = await import('@/lib/billing/trial-onboarding-emails');
      found = await readTrialFound(supabase, email, new Date(subscription.trial_start * 1000));
    }
    try {
      const result = await sendTrialReminderEmail(subscription.id, {
        found,
        email,
        planLabel: trialPlanLabel(item?.price?.id, subscription.metadata?.tier),
        amountUsd: amount,
        interval: item?.price?.recurring?.interval === 'year' ? 'year' : 'month',
        trialEnd: new Date(subscription.trial_end * 1000),
      });
      return NextResponse.json({ received: true, action: `trial_reminder_${result}` });
    } catch (err) {
      console.error('[stripe-webhook] trial reminder send failed:', err);
      return NextResponse.json({ error: 'trial reminder send failed' }, { status: 500 });
    }
  }

  // Handle subscription cancellation - revoke FHC access
  if (event.type === 'customer.subscription.deleted' ||
      event.type === 'customer.subscription.updated') {
    const subscription = event.data.object as Stripe.Subscription;

    // Mirror EVERY status change immediately (not only cancellations): a cancelled
    // pooled subscription must stop paying for its members at once, and a reactivated
    // one must resume. Re-reads Stripe, so event order cannot regress the row.
    try {
      const { mirrorSubscription } = await import('@/lib/stripe/subscription-mirror');
      const m = await mirrorSubscription(subscription.id);
      if (!m.ok) console.error('[stripe-webhook] subscription mirror failed (non-fatal):', m);
      // A status change or renewal re-applies the briefings stamp (never a downgrade; cancel is revoked below).
      else await refreshStampAfterMirror(typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id);
    } catch (mirrorErr) {
      console.error('[stripe-webhook] subscription mirror failed (non-fatal):', mirrorErr);
    }

    // Only process if subscription is canceled/ended
    if (event.type === 'customer.subscription.updated' &&
        subscription.status !== 'canceled' &&
        subscription.status !== 'unpaid' &&
        subscription.status !== 'past_due') {
      // Not a cancellation, just a regular update
      return NextResponse.json({ received: true, action: 'ignored' });
    }

    // Mindy Pro / Team subscription ended (incl. a cancelled 14-day trial at its end): end app
    // access unless another source of Pro remains. Fails safe — any lookup error keeps access.
    // past_due is not terminal (Stripe is still retrying), so it is a no-op here.
    // Shared by the Mindy app, Alert Pro and FHC branches below.
    // Stripe will not redeliver an event we answered 200, so a fail-safe keep must be seen by a person.
    // One alert per event: the membership-Pro and FHC checks share the same lookups, so one failure would page twice.
    let checkFailedAlerted = false;
    const alertCheckFailed = async (kind: string, email: string, detail?: string) => {
      if (checkFailedAlerted) return;
      checkFailedAlerted = true;
      const delivery = await sendOpsAlert({
        subject: `${kind} subscription ended but the other-source check failed: access KEPT, needs review`,
        html: `<p>${kind} subscription ${subscription.id} (${subscription.status}) ended for ${email}. The check for other live sources failed, so access was kept (fail safe). Review and revoke by hand if nothing else grants it.</p><p>Error: ${detail || 'unknown'}</p><p>Event: ${event.id}</p>`,
        alertKey: 'stripe_webhook_access_end_check_failed',
      }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
      // The alert is the only signal a person gets (Stripe will not redeliver a 200): log loudly if it reached nobody.
      if (!delivery?.ok) console.error('[stripe-webhook] ops alert NOT delivered (access kept, needs review):', email, delivery);
    };
    // A deferral (503 because the registry is unknown) must outlive Stripe's ~3 day retry window: persist one record per
    // event, and remove it only when a later delivery completes the decision (deferred-cancellations.ts).
    const deferredStores = { kv: kv as unknown as DeferredStoreKv, sb: supabase };
    const deferredMode = event.livemode ? 'live' : 'test';
    const deferCancellation = async (kind: string, email: string) => {
      const out = await recordDeferredCancellation(
        { mode: deferredMode, eventId: event.id, subscriptionId: subscription.id, kind, eventCreated: event.created, email },
        deferredStores,
      );
      if (!out.durable) console.error('[stripe-webhook] deferred cancellation record was not persisted:', event.id, out.errors);
      return out;
    };
    const settleDeferred = () => resolveDeferredCancellation(deferredMode, event.id, deferredStores);
    // Store errors can echo a row's key; the alert carries Stripe ids only.
    const scrubEmails = (text: string) => text.replace(/[^\s@<>()'"]+@[^\s@<>()'"]+/g, '[email removed]');
    // Persist each deferral before consulting the daily alert gate. A deferral that no store accepted is never covered by
    // the day's gate: it alerts under its own per-event fingerprint, so a late arrival is reported even after the daily
    // alert went out.
    const alertRegistryRetry = async (kind: string, email: string) => {
      const out = await deferCancellation(kind, email);
      const persisted = out.durable;
      const baseKey = event.livemode ? 'stripe_webhook_registry_unavailable_retry' : 'stripe_webhook_registry_unavailable_retry_test';
      const key = persisted ? baseKey : `${baseKey}_unpersisted`;
      const fingerprint = persisted ? new Date().toISOString().slice(0, 10) : event.id;
      try {
        const gate = supabase ? await shouldSendAlert(supabase, key, fingerprint) : { send: true };
        if (!gate.send) return;
        const delivery = await sendOpsAlert({
          subject: persisted
            ? `${kind} subscription end is waiting on the private account registry (Stripe is retrying)`
            : `${kind} subscription end is waiting on the private account registry and NO durable record could be written`,
          html: `<p>${kind} subscription ${subscription.id} ended, but the private account registry (MINDY_PRIVATE_ACCOUNT_REGISTRIES) is missing or malformed, so the advocate check is unknown and access was not revoked. The webhook answered 503, so Stripe is redelivering, for about 3 days only.</p><p>Restore the registry configuration and reconcile every deferred event using the Stripe deferred-cancellations runbook. Stripe delivery retries expire.</p><p>Durable record for this event: ${persisted ? `available (${(out as { store: string }).store})` : `NOT written (${scrubEmails((out as { errors: string[] }).errors.join('; '))}). Reconcile this event ID by hand from Stripe`}.</p><p>Event: ${event.id}</p>`,
          alertKey: key,
          dedupe: { key, fingerprint },
        });
        if (!delivery?.ok) console.error('[stripe-webhook] registry-retry alert NOT delivered:', delivery);
      } catch (e) {
        console.error('[stripe-webhook] registry-retry alert failed:', e instanceof Error ? e.message : String(e));
      }
    };
    if (isMindyAppSubscription(subscription)) {
      if (!isTerminalStatus(subscription.status)) {
        return NextResponse.json({ received: true, action: 'app_subscription_not_ended' });
      }
      const cust = await stripe.customers.retrieve(subscription.customer as string).catch(() => null);
      const appEmail = cust && !cust.deleted && cust.email ? cust.email.toLowerCase() : '';
      if (!appEmail) {
        console.error('[stripe-webhook] app subscription ended but no customer email', subscription.id);
        return NextResponse.json({ received: true, action: 'app_access_no_email' });
      }
      const result = await endAppAccessIfNoOtherSource(appEmail, subscription, {
        listSubscriptionsForEmail: (e) => listSubscriptionsForPerson(stripe, { endedSub: subscription, emails: [cust && !cust.deleted ? cust.email : null, e] }),
        async listPurchases(e) {
          if (!supabase) throw new Error('supabase not configured');
          // Completed, non-superseded purchases only (access-end-sources.ts).
          const { data, error } = await fetchActivePurchases(supabase, e, 'product_id, product_name');
          if (error) throw new Error(error.message);
          return (data || []) as Array<{ product_id: string | null; product_name: string | null }>;
        },
        isAdvocate: (e) => advocateStatus(e), // null (registry unavailable) keeps access
        revokePro: async (e) => revokeBriefingsAccessBothSides(e),
        async revokeTeam(e) {
          if (!supabase) return { ok: false, failure: 'supabase not configured' };
          const { error } = await supabase.from('user_profiles')
            .update({ access_team: false, updated_at: new Date().toISOString() }).eq('email', e);
          return error ? { ok: false, failure: error.message } : { ok: true };
        },
      });
      console.log(`[stripe-webhook] app subscription ${subscription.id} ended for ${appEmail}:`, result);
      if (result.action === 'kept' && result.keep === 'check_failed' && result.detail === ADVOCATE_REGISTRY_UNAVAILABLE) {
        await alertRegistryRetry('Mindy app', appEmail);
        // Registry outage ONLY (scoped: other event types and other check failures are untouched): non-2xx so Stripe
        // redelivers once the registry is back (the revocation is idempotent). A 200 here would let a non-advocate who
        // cancelled keep paid access forever. Forget the event id so this warm instance does not swallow the retry.
        processedEvents.delete(event.id);
        return NextResponse.json({ received: false, action: 'app_access_retry', reason: 'advocate_registry_unavailable' }, { status: 503 });
      }
      if (result.revokeFailed) {
        // A Pro/Team revocation WRITE failed (not a lookup): never a 2xx, or Stripe stops retrying with access still on.
        // Every write is idempotent; forget the event id so this warm instance does not swallow the retry.
        processedEvents.delete(event.id);
        await alertRevocationIncomplete({
          sb: supabase, capability: 'mindy_app', subscriptionId: subscription.id, email: appEmail, eventId: event.id,
          eventCreated: event.created, kvFailed: false, profileFailed: false, detail: result.detail,
        });
        return NextResponse.json({ received: false, action: 'revocation_incomplete', result }, { status: 500 });
      }
      if (result.action === 'kept' && result.keep === 'check_failed') await alertCheckFailed('Mindy app', appEmail, result.detail);
      if (result.revokedPro || result.revokedTeam) {
        await recordAccessGrant({
          email: appEmail,
          capability: result.revokedPro ? 'briefings' : 'team',
          action: 'revoke',
          source: 'stripe_webhook',
          tier: result.revokedTeam ? 'team' : 'briefings',
          actor: 'stripe',
          reason: `${event.type} — subscription ${subscription.id} ${subscription.status}`,
          wroteProfile: true,
          wroteKv: result.revokedPro,
          metadata: { event_id: event.id, result },
        }).catch((e: unknown) => console.error('[stripe-webhook] revoke audit failed (non-fatal):', e));
      }
      await settleDeferred();
      return NextResponse.json({ received: true, action: `app_access_${result.action}`, result });
    }

    // FHC membership / Alert Pro (detection shared with the end-of-subscription rule in fhc-subscription-end.ts).
    // Every spelling Stripe holds is queried (its email filter is case-sensitive); see access-end-sources.ts.
    let stripeEmailAsStored: string | null = null;
    const listSubscriptionsForEmail = (e: string) =>
      listSubscriptionsForPerson(stripe, { endedSub: subscription, emails: [stripeEmailAsStored, e] });
    const isFHCSubscription = isFhcSubscription(subscription);
    const isAlertProSubscription = isAlertProSub(subscription);

    if (!isFHCSubscription && !isAlertProSubscription) {
      console.log('Non-FHC/AlertPro subscription event, ignoring');
      return NextResponse.json({ received: true, action: 'ignored' });
    }

    // past_due is not an end (Stripe is still retrying the card): never downgrade on it.
    if (!isTerminalStatus(subscription.status)) {
      return NextResponse.json({ received: true, action: 'subscription_not_ended' });
    }

    // Handle Alert Pro cancellation
    if (isAlertProSubscription) {
      const customerId = typeof subscription.customer === 'string'
        ? subscription.customer
        : subscription.customer?.id;

      if (customerId) {
        const customer = await stripe.customers.retrieve(customerId);
        if (!customer.deleted && customer.email) {
          stripeEmailAsStored = customer.email;
          const email = customer.email.toLowerCase();
          console.log(`🚫 Alert Pro subscription canceled for: ${email}`);

          // FHC membership includes Alert Pro: a live FHC (or another Alert Pro) subscription keeps it.
          const alertPlan = await planAlertProAccessEnd(email, subscription, {
            listSubscriptionsForEmail,
            async listPurchases(e) {
              if (!supabase) throw new Error('supabase not configured');
              // Completed, non-superseded purchases only (access-end-sources.ts).
              const { data, error } = await fetchActivePurchases(supabase, e, 'product_id, product_name, tier, bundle');
              if (error) throw new Error(error.message);
              return (data || []) as PurchaseRow[];
            },
            readHunterProKv: (e) => kv.get(`ospro:${e}`),
          });
          console.log(`[stripe-webhook] Alert Pro subscription ${subscription.id} ended for ${email}:`, alertPlan);
          if (alertPlan.action === 'kept') {
            if (alertPlan.keep === 'check_failed') await alertCheckFailed('Alert Pro', email, alertPlan.detail);
            return NextResponse.json({ received: true, action: 'alert_pro_kept', plan: alertPlan });
          }
          if (alertPlan.action !== 'revoke') {
            return NextResponse.json({ received: true, action: 'subscription_not_ended' });
          }

          // Mark the subscription ended. The alert frequency is the person's PREFERENCE (daily alerts are
          // free for everyone), so cancelling never resets it.
          if (supabase) {
            await supabase
              .from('user_notification_settings')
              .update({
                subscription_status: 'canceled',
                updated_at: new Date().toISOString(),
              })
              .eq('user_email', email);
          }

          // Checkout granted alertpro: + ospro: + access_hunter_pro (Alert Pro includes Opportunity Hunter Pro).
          // Revoke all three unless a purchase or a non-checkout grant also gives Hunter Pro.
          const kvKeys = [`alertpro:${email}`, ...(alertPlan.revokeHunterPro ? [`ospro:${email}`] : [])];
          let kvFailed = false;
          try {
            for (const k of kvKeys) await kv.del(k);
            console.log(`✅ Revoked Alert Pro for: ${email} (${kvKeys.map((k) => k.split(':')[0]).join(', ')})`);
          } catch (kvError) {
            kvFailed = true;
            console.error('[stripe-webhook] KV error revoking Alert Pro — asking Stripe to retry:', kvError);
          }

          let wroteProfile = true;
          if (alertPlan.revokeHunterPro && supabase) {
            const { error: flagError } = await supabase
              .from('user_profiles')
              .update({ access_hunter_pro: false, updated_at: new Date().toISOString() })
              .eq('email', email);
            if (flagError) { wroteProfile = false; console.error('[stripe-webhook] access_hunter_pro revoke failed:', flagError); }
          }

          await recordAccessGrant({
            email,
            capability: 'alert_pro',
            action: 'revoke',
            source: 'stripe_webhook',
            actor: 'stripe',
            reason: `${event.type} — Alert Pro subscription ${subscription.id} ${subscription.status}; ${alertPlan.revokeHunterPro ? 'revoked Hunter Pro too' : `kept Hunter Pro (${alertPlan.hunterKeptBy})`}`,
            wroteProfile,
            wroteKv: !kvFailed,
            metadata: { event_id: event.id, plan: alertPlan, kv_keys: kvKeys.map((k) => k.split(':')[0]) },
          }).catch((e: unknown) => console.error('[stripe-webhook] Alert Pro revoke audit failed (non-fatal):', e));

          if (kvFailed || !wroteProfile) {
            // A KV delete OR the access_hunter_pro profile write failed: non-2xx so Stripe redelivers (the
            // revocation is idempotent). Forget the event id, or this warm instance's in-memory dedup would
            // swallow the retry.
            processedEvents.delete(event.id);
            await alertRevocationIncomplete({
              sb: supabase, capability: 'alert_pro', subscriptionId: subscription.id, email, eventId: event.id,
              eventCreated: event.created, kvFailed, profileFailed: !wroteProfile,
            });
            return NextResponse.json({ received: false, action: 'revocation_incomplete', kvFailed, profileFailed: !wroteProfile }, { status: 500 });
          }
          return NextResponse.json({
            received: true,
            action: 'alert_pro_revoked',
            reason: subscription.status,
            revokedHunterPro: alertPlan.revokeHunterPro,
            ...(alertPlan.hunterKeptBy ? { hunterKeptBy: alertPlan.hunterKeptBy } : {}),
          });
        }
      }

      return NextResponse.json({ received: true, action: 'alert_pro_no_customer_email' });
    }

    // Get customer email
    const customerId = typeof subscription.customer === 'string'
      ? subscription.customer
      : subscription.customer?.id;

    if (!customerId) {
      return NextResponse.json({ error: 'No customer ID' }, { status: 400 });
    }

    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted || !customer.email) {
      return NextResponse.json({ error: 'Customer not found or no email' }, { status: 400 });
    }

    stripeEmailAsStored = customer.email;
    const email = customer.email.toLowerCase();
    console.log(`🚫 FHC subscription canceled for: ${email}`);

    // Set when the Pro Member part could not be decided (registry unknown): the FHC part still runs, then the response
    // is a 503 so Stripe redelivers (both parts are idempotent).
    let membershipRegistryRetry = false;
    // The Pro revocation write itself failed (not a lookup): the independent FHC work still ran, but the event must not
    // be acknowledged or Stripe stops retrying while the cancelled membership keeps Pro.
    let membershipRevokeError: string | null = null;
    const fhcResponse = async (body: Record<string, unknown>) => {
      if (membershipRevokeError !== null) {
        processedEvents.delete(event.id);
        await alertRevocationIncomplete({
          sb: supabase, capability: 'membership_pro', subscriptionId: subscription.id, email, eventId: event.id,
          eventCreated: event.created, kvFailed: false, profileFailed: false, detail: membershipRevokeError,
        });
        return NextResponse.json(
          { ...body, received: false, action: 'revocation_incomplete', fhcAction: body.action, retry: 'membership_pro', reason: 'membership_revoke_failed' },
          { status: 500 },
        );
      }
      if (!membershipRegistryRetry) {
        await settleDeferred();
        return NextResponse.json(body);
      }
      processedEvents.delete(event.id);
      return NextResponse.json({ ...body, received: false, retry: 'membership_pro', reason: 'advocate_registry_unavailable' }, { status: 503 });
    };
    // $99 Pro Member plan ended → end the Mindy Pro it gave, only if this link granted it and nothing else grants
    // Pro (membership-pro.ts). Independent of the FHC tool flags below; a lookup error keeps access and alerts.
    try {
      const memPlan = await planMembershipProEnd(email, subscription, {
        listSubscriptionsForEmail,
        async listPurchases(e) {
          if (!supabase) throw new Error('supabase not configured');
          const { data, error } = await fetchActivePurchases(supabase, e, 'product_id, product_name');
          if (error) throw new Error(error.message);
          return (data || []) as Array<{ product_id: string | null; product_name: string | null }>;
        },
        isAdvocate: (e) => advocateStatus(e), // null (registry unavailable) keeps access
        async lastAccessGrant(e) {
          if (!supabase) throw new Error('supabase not configured');
          const { data, error } = await supabase.from('mi_admin_grants')
            .select('actor_email, action, tier').eq('target_email', e).in('tier', ['pro', 'team'])
            .order('created_at', { ascending: false }).limit(1);
          if (error) throw new Error(error.message);
          const row = (data || [])[0] as { actor_email?: string; action?: string; tier?: string } | undefined;
          if (!row) return null;
          // tier-display-ok: reads which grant-ledger row this is (pro vs team), not a plan gate.
          const rowTier: 'pro' | 'team' = row.tier === 'team' ? 'team' : 'pro';
          return { actor: String(row.actor_email || ''), action: row.action === 'revoke' ? 'revoke' : 'grant', tier: rowTier };
        },
      });
      console.log(`[stripe-webhook] membership Pro end for ${email}:`, memPlan);
      if (memPlan.action === 'kept' && memPlan.keep === 'check_failed' && memPlan.detail === ADVOCATE_REGISTRY_UNAVAILABLE) {
        // Same scoped retry as the app path, but the INDEPENDENT FHC revocation below still runs now (it does not depend
        // on the advocate registry); the response becomes 503 at the end so Stripe redelivers for the Pro Member part.
        membershipRegistryRetry = true;
        await alertRegistryRetry('Pro Member (Mindy Pro)', email);
      }
      // Registry case is alerted once a day above; the general check-failed alert has no cross-request dedupe and would
      // fire again on every Stripe redelivery.
      else if (memPlan.action === 'kept' && memPlan.keep === 'check_failed') await alertCheckFailed('Pro Member (Mindy Pro)', email, memPlan.detail);
      if (memPlan.action === 'revoke') {
        const { applyMemberGrant } = await import('@/lib/admin/member-grants');
        const r: { success: boolean; error?: string } = await applyMemberGrant({
          targetEmail: email, actorEmail: MEMBERSHIP_GRANT_ACTOR, tier: 'pro', action: 'revoke', sendWelcome: false,
          note: `$99 Pro Member plan ${subscription.id} ${subscription.status}`,
        }).catch((e: unknown) => ({ success: false, error: e instanceof Error ? e.message : String(e) }));
        if (!r.success) {
          membershipRevokeError = r.error || 'membership Pro revoke failed';
          console.error('[stripe-webhook] membership Pro revoke failed — asking Stripe to retry:', membershipRevokeError);
        }
        await recordAccessGrant({
          email, capability: 'briefings', action: 'revoke', source: 'stripe_webhook', tier: 'briefings',
          actor: MEMBERSHIP_GRANT_ACTOR, reason: `${event.type} — $99 Pro Member plan ${subscription.id} ${subscription.status}`,
          wroteKv: r.success, wroteProfile: r.success, metadata: { event_id: event.id, via: 'membership', ok: r.success, error: r.error ?? null },
        }).catch((e: unknown) => console.error('[stripe-webhook] membership revoke audit failed (non-fatal):', e));
      }
    } catch (memEndErr) {
      console.error('[stripe-webhook] membership Pro end failed (access kept):', memEndErr);
      await alertCheckFailed('Pro Member (Mindy Pro)', email, memEndErr instanceof Error ? memEndErr.message : String(memEndErr));
    }

    // Revoke ONLY what no other source grants (fhc-subscription-end.ts): another live FHC subscription keeps
    // everything; a Hunter Pro / Market Assassin purchase keeps that flag; a lookup error keeps all (fail safe).
    const plan = await planFhcAccessEnd(email, subscription, {
      listSubscriptionsForEmail,
      async listPurchases(e) {
        if (!supabase) throw new Error('supabase not configured');
        // Completed, non-superseded purchases only (access-end-sources.ts).
        const { data, error } = await fetchActivePurchases(supabase, e, 'product_id, product_name, tier, bundle');
        if (error) throw new Error(error.message);
        return (data || []) as PurchaseRow[];
      },
    });
    console.log(`[stripe-webhook] FHC subscription ${subscription.id} ended for ${email}:`, plan);
    if (plan.action !== 'revoke') {
      if (plan.action === 'kept' && plan.keep === 'check_failed') await alertCheckFailed('FHC', email, plan.detail);
      return await fhcResponse({ received: true, action: `fhc_access_${plan.action}`, plan });
    }

    // KV first, so the audit row records what KV actually did. Only the keys whose access was revoked: a kept
    // Market Assassin / Hunter Pro purchase keeps its key, and the person's own live Alert Pro keeps alertpro:.
    const kvKeys = [
      ...(plan.revoke.includes('access_assassin_standard') ? [`ma:${email}`] : []),
      ...(plan.keepAlertPro ? [] : [`alertpro:${email}`]),
      ...(plan.revoke.includes('access_hunter_pro') ? [`ospro:${email}`] : []),
    ];
    let wroteKv = kvKeys.length === 0;
    try {
      for (const k of kvKeys) await kv.del(k);
      wroteKv = true;
      if (kvKeys.length) console.log(`✅ Revoked KV access for FHC member: ${email} (${kvKeys.map((k) => k.split(':')[0]).join(', ')})`);
    } catch (kvError) {
      console.error('KV error revoking access:', kvError);
    }

    let profileFailed = false;
    if (supabase && plan.revoke.length) {
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const f of plan.revoke) updates[f] = false;
      const { error: updateError } = await supabase
        .from('user_profiles')
        .update(updates)
        .eq('email', email);

      if (updateError) {
        profileFailed = true;
        console.error('Error revoking access — asking Stripe to retry:', updateError);
      } else {
        console.log(`✅ Revoked Supabase access for: ${email} (${plan.revoke.join(', ')}; kept ${plan.kept.join(', ') || 'none'})`);
        // A Stripe redelivery (e.g. the registry-unknown 503) re-runs this idempotent revoke: record the audit row once
        // per event. If the lookup fails, record it (a duplicate row beats a missing one).
        const { data: priorAudit, error: priorAuditErr } = await supabase.from('access_grants')
          .select('id').eq('capability', 'fhc_membership').eq('metadata->>event_id', event.id).limit(1);
        if (!priorAuditErr && (priorAudit?.length ?? 0) > 0) {
          console.log(`[stripe-webhook] FHC revoke audit already recorded for ${event.id}; not duplicated`);
        } else await recordAccessGrant({
          email,
          capability: 'fhc_membership',
          action: 'revoke',
          source: 'stripe_webhook',
          actor: 'stripe',
          reason: `${event.type} — FHC subscription ${subscription.id} ${subscription.status}; revoked ${plan.revoke.join(', ')}; kept ${plan.kept.join(', ') || 'none'}`,
          wroteProfile: true,
          wroteKv,
          metadata: { event_id: event.id, plan, kv_keys: kvKeys.map((k) => k.split(':')[0]) },
        }).catch((e: unknown) => console.error('[stripe-webhook] FHC revoke audit failed (non-fatal):', e));
      }
    }

    if (supabase && !plan.keepAlertPro) {
      // Mark the membership ended (not while their own Alert Pro subscription is live). The alert frequency is
      // the person's PREFERENCE (daily alerts are free for everyone), so cancelling never resets it.
      await supabase
        .from('user_notification_settings')
        .update({
          subscription_status: 'canceled',
          updated_at: new Date().toISOString(),
        })
        .eq('user_email', email);
    }

    if (!wroteKv || profileFailed) {
      // A KV delete or the profile-flag write failed: return non-2xx so Stripe redelivers. Every step above is
      // idempotent (flags set to false, KV deletes, audit row records what happened). Forget the event id so the
      // warm-instance dedup lets the retry through.
      processedEvents.delete(event.id);
      await alertRevocationIncomplete({
        sb: supabase, capability: 'fhc_membership', subscriptionId: subscription.id, email, eventId: event.id,
        eventCreated: event.created, kvFailed: !wroteKv, profileFailed,
      });
      return NextResponse.json({ received: false, action: 'revocation_incomplete', revoked: plan.revoke, kvFailed: !wroteKv, profileFailed }, { status: 500 });
    }

    return await fhcResponse({
      received: true,
      action: 'revoked',
      email,
      reason: subscription.status,
      revoked: plan.revoke,
      kept: plan.kept,
      keptAlertPro: plan.keepAlertPro,
    });
  }

  return NextResponse.json({ received: true });
}

// Re-apply the live-subscription briefings stamp from the freshly mirrored subscriptions. Non-fatal: a failure is
// logged and never fails the webhook (Stripe would retry the whole event).
async function refreshStampAfterMirror(stripeCustomerId: string | null | undefined) {
  try {
    const { refreshSubscriptionStamp } = await import('@/lib/billing/refresh-subscription-stamp');
    const db = getSupabase();
    if (!db) return;
    const r = await refreshSubscriptionStamp(db, stripeCustomerId);
    if (r.outcome === 'failed') console.error('[stripe-webhook] briefings stamp refresh failed (non-fatal):', r.reason);
    else if (r.outcome === 'updated') console.log(`[stripe-webhook] briefings stamp -> ${r.access} until ${r.expiry ?? 'open'} for ${r.email}`);
  } catch (e) {
    console.error('[stripe-webhook] briefings stamp refresh failed (non-fatal):', e);
  }
}
