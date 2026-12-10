/**
 * Mindy MCP auto-recharge — "card on file, refill when low" (OpenAI/Anthropic-API style).
 *
 * A user turns it on and sets a rule: when my balance drops below THRESHOLD, charge my
 * saved card for a REFILL PACK. Charges are OFF-SESSION Stripe PaymentIntents against a
 * card the user saved earlier (customer-present, via a setup Checkout — Stripe requires
 * that consent before we can charge off-session).
 *
 * Safety rails:
 *   - Atomic CLAIM (mcp_autorecharge_claim) so concurrent low-balance tool calls fire
 *     ONE charge, not ten — plus a debounce window and a per-day attempt cap.
 *   - Grant is idempotent by the PaymentIntent id (applyCreditOnce) — a charge can never
 *     double-grant, even under Stripe webhook re-delivery + this inline path both firing.
 *   - Decline handling: consecutive_failures++ → PAUSE after MAX_FAILURES + email the user.
 *
 * We store ONLY Stripe ids (customer, payment_method) — never card data (PCI = Stripe).
 */
import { randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { kv } from '@vercel/kv';
import { getStripe } from '@/lib/stripe';
import { getOrCreateStripeCustomerId } from '@/lib/stripe/resolve-customer';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { applyCreditOnce } from './credits';
import { CREDIT_PACKAGES, creditsForPackage, type CreditPackage } from './packages';
import { sendCreditReceiptEmail } from './credit-emails';
import { sendEmail } from '@/lib/send-email';

// Inline fast-path fires only when a debit leaves the balance under this floor; the
// engine then reads the user's real (lower) threshold. Threshold is clamped at/below
// this floor (see THRESHOLD_MAX) so the inline after()-path always catches a low
// balance; anything set higher would still be caught by the cron backstop.
export const AUTORECHARGE_SIGNAL_FLOOR = Math.max(
  50,
  Number(process.env.MCP_AUTORECHARGE_FLOOR ?? '500') || 500,
);
const DEBOUNCE_SECONDS = 90; // one charge per user per 90s, max
const DAILY_CAP = Math.max(1, Number(process.env.MCP_AUTORECHARGE_DAILY_CAP ?? '3') || 3);
const MAX_FAILURES = 2; // consecutive declines before we pause + email
const STRIPE_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000; // Stripe's 24h idempotency-key window
const MAX_RECONCILE_PAGES = 20; // safety cap on Stripe paymentIntents.list pagination
export const THRESHOLD_MIN = 10;
export const THRESHOLD_MAX = AUTORECHARGE_SIGNAL_FLOOR;

const AFFIRMATIVE_CARD_FAILURE_CODES = new Set([
  'card_declined',
  'expired_card',
  'insufficient_funds',
  'incorrect_cvc',
  'incorrect_number',
  'invalid_expiry_month',
  'invalid_expiry_year',
  'authentication_required',
  'payment_intent_authentication_failure',
  'payment_intent_payment_attempt_failed',
  'lost_card',
  'stolen_card',
  'generic_decline',
  'do_not_honor',
]);

/**
 * True ONLY when a Stripe error carries affirmative card/payment-method failure evidence
 * (StripeCardError, rawType 'card_error', a decline_code, or an explicit card-decline code).
 * Auth, permission, configuration, invalid-request, transport, rate-limit, idempotency, and
 * generic runtime errors return false so they never increment consecutive_failures, pause
 * auto-recharge, or send an inaccurate "card declined" email (#3130).
 */
export function isAffirmativeCardFailure(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as {
    type?: unknown;
    rawType?: unknown;
    code?: unknown;
    decline_code?: unknown;
    raw?: { type?: unknown; code?: unknown; decline_code?: unknown };
  };
  if (e.type === 'StripeCardError' || e.rawType === 'card_error' || e.raw?.type === 'card_error') {
    return true;
  }
  if (typeof e.decline_code === 'string' && e.decline_code.length > 0) return true;
  if (typeof e.raw?.decline_code === 'string' && e.raw.decline_code.length > 0) return true;
  const code = typeof e.code === 'string' ? e.code : typeof e.raw?.code === 'string' ? e.raw.code : '';
  return code.length > 0 && AFFIRMATIVE_CARD_FAILURE_CODES.has(code);
}

export interface PendingAutoRechargeAttempt {
  attemptId: string;
  userEmail: string;
  customerId: string;
  paymentMethodId: string;
  packageId: string;
  credits: number;
  amountCents: number;
  createdAt: number;
  paymentIntentId?: string;
}

const pendingAttemptKey = (user: string) => `mcp:autorecharge:attempt:${user.toLowerCase()}`;

/**
 * Atomic Redis Lua scripts for pending-attempt state transitions (no GET-then-DEL / GET-then-SET
 * TOCTOU window where a delayed worker for attempt A could delete or overwrite a newer attempt B).
 */
const DELETE_PENDING_IF_ATTEMPT_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, parsed = pcall(cjson.decode, raw)
if not ok or type(parsed) ~= 'table' or parsed.attemptId ~= ARGV[1] then
  return 0
end
return redis.call('DEL', KEYS[1])
`.trim();

const STAMP_PENDING_PI_IF_ATTEMPT_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, parsed = pcall(cjson.decode, raw)
if not ok or type(parsed) ~= 'table' or parsed.attemptId ~= ARGV[1] then
  return 0
end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`.trim();

async function readPendingAttempt(user: string): Promise<PendingAutoRechargeAttempt | null> {
  const val = await kv.get<PendingAutoRechargeAttempt>(pendingAttemptKey(user));
  return val && typeof val === 'object' && typeof val.attemptId === 'string' ? val : null;
}

/**
 * Atomically persist a brand-new pending attempt ONLY when no pending attempt currently exists
 * (`NX`), WITHOUT a KV TTL so unresolved charges remain durable beyond Stripe's 24-hour
 * idempotency window until reconciliation or webhook settlement clears them.
 */
async function createPendingAttempt(attempt: PendingAutoRechargeAttempt): Promise<boolean> {
  const res = await kv.set(pendingAttemptKey(attempt.userEmail), attempt, { nx: true });
  return res === 'OK';
}

/**
 * Atomically stamp `paymentIntentId` onto an existing pending attempt ONLY if the stored record
 * still belongs to `attempt.attemptId` (single Redis Lua EVAL — a delayed completion for attempt A
 * can never resurrect A after settlement or overwrite a newer attempt B). Preserves no-TTL durability.
 */
async function stampPendingAttemptPaymentIntent(
  attempt: PendingAutoRechargeAttempt,
  paymentIntentId: string,
): Promise<boolean> {
  const updated: PendingAutoRechargeAttempt = { ...attempt, paymentIntentId };
  const stamped = await kv.eval<[string, string], number>(
    STAMP_PENDING_PI_IF_ATTEMPT_LUA,
    [pendingAttemptKey(attempt.userEmail)],
    [attempt.attemptId, JSON.stringify(updated)],
  );
  return Number(stamped) === 1;
}

/**
 * Atomically clear a persisted pending auto-recharge attempt ONLY if the stored record still
 * belongs to `expectedAttemptId` (single Redis Lua EVAL — no GET/DEL race where a delayed
 * completion for attempt A can delete a newer attempt B). Non-fatal on KV error.
 */
export async function clearPendingAutoRechargeAttempt(
  user: string,
  expectedAttemptId: string,
): Promise<boolean> {
  if (!expectedAttemptId) return false;
  const key = pendingAttemptKey(user);
  try {
    const deleted = await kv.eval<[string], number>(
      DELETE_PENDING_IF_ATTEMPT_LUA,
      [key],
      [expectedAttemptId],
    );
    return Number(deleted) === 1;
  } catch (err) {
    console.error(`[mcp:autorecharge] clearPendingAutoRechargeAttempt failed for ${user} (non-fatal):`, err);
    return false;
  }
}

export interface AutoRechargeSettings {
  userEmail: string;
  enabled: boolean;
  thresholdCredits: number;
  refillPackage: string;
  hasCard: boolean;
  cardBrand: string | null;
  cardLast4: string | null;
  paused: boolean;
  consecutiveFailures: number;
  lastRechargeAt: string | null;
  // present only server-side (not returned to the client UI)
  stripeCustomerId?: string | null;
  stripePaymentMethodId?: string | null;
}

interface Row {
  user_email: string;
  enabled: boolean;
  threshold_credits: number;
  refill_package: string;
  stripe_customer_id: string | null;
  stripe_payment_method_id: string | null;
  card_brand: string | null;
  card_last4: string | null;
  paused: boolean;
  consecutive_failures: number;
  last_recharge_at: string | null;
}

function toSettings(r: Row): AutoRechargeSettings {
  return {
    userEmail: r.user_email,
    enabled: r.enabled,
    thresholdCredits: r.threshold_credits,
    refillPackage: r.refill_package,
    hasCard: Boolean(r.stripe_customer_id && r.stripe_payment_method_id),
    cardBrand: r.card_brand,
    cardLast4: r.card_last4,
    paused: r.paused,
    consecutiveFailures: r.consecutive_failures,
    lastRechargeAt: r.last_recharge_at,
    stripeCustomerId: r.stripe_customer_id,
    stripePaymentMethodId: r.stripe_payment_method_id,
  };
}

/** Current settings for a user, or a disabled default if they've never touched it. */
export async function getAutoRecharge(email: string): Promise<AutoRechargeSettings> {
  const user = email.toLowerCase();
  const { data } = await getWriteClient()
    .from('mcp_autorecharge')
    .select('*')
    .eq('user_email', user)
    .maybeSingle();
  if (data) return toSettings(data as Row);
  return {
    userEmail: user,
    enabled: false,
    thresholdCredits: 100,
    refillPackage: 'refill', // the single top-up SKU (GOS #015); legacy 'plus'/'scale' safely fall back to CREDIT_PACKAGES[0]
    hasCard: false,
    cardBrand: null,
    cardLast4: null,
    paused: false,
    consecutiveFailures: 0,
    lastRechargeAt: null,
    stripeCustomerId: null,
    stripePaymentMethodId: null,
  };
}

/** Upsert the user-editable settings (enable/disable, threshold, pack). */
export async function setAutoRecharge(
  email: string,
  patch: { enabled?: boolean; thresholdCredits?: number; refillPackage?: string },
): Promise<AutoRechargeSettings> {
  const user = email.toLowerCase();
  const update: Record<string, unknown> = { user_email: user, updated_at: new Date().toISOString() };
  if (patch.enabled !== undefined) update.enabled = patch.enabled;
  if (patch.thresholdCredits !== undefined) {
    update.threshold_credits = Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.floor(patch.thresholdCredits)));
  }
  if (patch.refillPackage !== undefined && creditsForPackage(patch.refillPackage) !== null) {
    update.refill_package = patch.refillPackage;
  }
  await getWriteClient().from('mcp_autorecharge').upsert(update, { onConflict: 'user_email' });
  return getAutoRecharge(user);
}

/**
 * Persist a newly-saved card (from the setup Checkout webhook). A fresh card clears the
 * paused/failure state — the user fixed the payment problem — and enables auto-recharge.
 */
export async function saveAutoRechargeCard(
  email: string,
  card: { customerId: string; paymentMethodId: string; brand: string | null; last4: string | null },
): Promise<void> {
  const user = email.toLowerCase();
  await getWriteClient().from('mcp_autorecharge').upsert(
    {
      user_email: user,
      enabled: true,
      paused: false,
      consecutive_failures: 0,
      stripe_customer_id: card.customerId,
      stripe_payment_method_id: card.paymentMethodId,
      card_brand: card.brand,
      card_last4: card.last4,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_email' },
  );
}

/**
 * Start a Stripe setup Checkout to save a card off-session. Reuses the user's existing
 * Stripe customer if we already have one; otherwise Checkout creates one. Returns the
 * hosted URL the client redirects to.
 */
export async function createSetupCheckout(email: string, baseUrl: string): Promise<string> {
  const user = email.toLowerCase();
  const stripe = getStripe();
  const existing = await getAutoRecharge(user);
  // Setup-mode Checkout wants a concrete Customer. Reuse ours if we already have one;
  // otherwise resolve-or-create so the customer id is deterministic (not left to Checkout).
  //
  // ⚠️ This used to call stripe.customers.create() directly whenever OUR stored id was
  // missing, without asking Stripe whether a customer for this email already existed. Every
  // click of the setup button before the id was persisted minted a NEW customer:
  // eric@govcongiants.com accumulated THREE (08:14, 08:27, 08:29 on 2026-07-16), all tagged
  // source=mcp_autorecharge. That fragments billing silently — the read side then has to guess
  // which record is real (see resolveStripeCustomerByEmail). getOrCreateStripeCustomerId checks
  // Stripe first, so a repeat click reuses the existing customer instead of adding another.
  const customerId = existing.stripeCustomerId
    || (await getOrCreateStripeCustomerId(stripe, user, {
         metadata: { source: 'mcp_autorecharge' },
       })).customerId;
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    currency: 'usd',
    payment_method_types: ['card'],
    customer: customerId,
    metadata: { type: MCP_AUTORECHARGE_SETUP_TYPE, user_email: user },
    success_url: `${baseUrl}/mcp/account?autorecharge=saved`,
    cancel_url: `${baseUrl}/mcp/account?autorecharge=cancelled`,
  });
  if (!session.url) throw new Error('Stripe returned no Checkout URL');
  return session.url;
}

export const MCP_AUTORECHARGE_SETUP_TYPE = 'mcp_autorecharge_setup';
export const MCP_AUTORECHARGE_PI_TYPE = 'mcp_autorecharge';

/**
 * Resolve a completed setup Checkout session → the saved customer + payment method +
 * card display fields, and persist them. Called from the Stripe webhook. Also sets the
 * PM as the customer's default so future charges use it.
 */
export async function handleAutoRechargeSetup(session: Stripe.Checkout.Session): Promise<boolean> {
  const meta = (session.metadata || {}) as Record<string, unknown>;
  if (meta.type !== MCP_AUTORECHARGE_SETUP_TYPE) return false;
  const email = (typeof meta.user_email === 'string' && meta.user_email) || session.customer_details?.email || null;
  if (!email) { console.error('[mcp:autorecharge] setup: no email', session.id); return true; }

  const stripe = getStripe();
  const siId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id;
  if (!siId) { console.error('[mcp:autorecharge] setup: no setup_intent', session.id); return true; }
  const si = await stripe.setupIntents.retrieve(siId);
  const pmId = typeof si.payment_method === 'string' ? si.payment_method : si.payment_method?.id;
  const customerId = (typeof session.customer === 'string' ? session.customer : session.customer?.id)
    || (typeof si.customer === 'string' ? si.customer : si.customer?.id);
  if (!pmId || !customerId) { console.error('[mcp:autorecharge] setup: missing pm/customer', session.id); return true; }

  const pm = await stripe.paymentMethods.retrieve(pmId);
  // Make it the customer's default so off-session PaymentIntents pick it up cleanly.
  await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: pmId } }).catch(() => {});

  await saveAutoRechargeCard(email, {
    customerId,
    paymentMethodId: pmId,
    brand: pm.card?.brand ?? null,
    last4: pm.card?.last4 ?? null,
  });
  console.log(`[mcp:autorecharge] card saved for ${email} (${pm.card?.brand} ****${pm.card?.last4})`);
  return true;
}

function packFor(id: string): CreditPackage {
  const hit = CREDIT_PACKAGES.find((p) => p.id === id);
  if (hit) return hit;
  // A stored id that no longer exists (the retired 'plus'/'scale' packs) still charges
  // correctly via this fallback — but SILENTLY, which is how it stayed invisible: the
  // /mcp/account <select> has no option matching the stale id, so the dropdown renders
  // blank while the backend quietly bills the current SKU (found 2026-07-27 on the only
  // auto-recharge row, stuck on 'plus' since the 07-19 repricing). Log it so the drift is
  // findable instead of silent; the row itself should be migrated to a live id.
  console.warn(
    `[autorecharge] unknown refill package "${id}" — falling back to "${CREDIT_PACKAGES[0].id}" ` +
      `($${CREDIT_PACKAGES[0].usd}/${CREDIT_PACKAGES[0].credits} cr). Migrate this row to a current package id.`,
  );
  return CREDIT_PACKAGES[0];
}

/**
 * THE eligibility rule for an automatic payment — mirrored EXACTLY by the SQL
 * `mcp_recharge_gate()` that the atomic claim (mcp_autorecharge_claim) enforces.
 *
 * Owner-approved invariant: an automatic payment is permitted only if the account would
 * still qualify after removing all ChatGPT-originated consumption in the current
 * attribution window — the window opened by the most recent INDEPENDENT FUNDING EVENT
 * (successful auto-recharge, customer-paid top-up, subscription allowance / renewal; the
 * SQL allowlist mcp_grant_resets_chatgpt_window(), mirrored in ./grant-reasons.ts).
 * `chatgptSpend` is that window's sum (S = mcp_credit_balance.chatgpt_spend_since_recharge),
 * so `balance + chatgptSpend` is the balance the account would have had without ChatGPT.
 *
 *   balance >= T                    → 'sufficient'
 *   balance <  T, balance + S >= T  → 'chatgpt_caused'  (ChatGPT drained it — no charge)
 *   balance <  T, balance + S <  T  → 'eligible'
 *
 * T is the CURRENT threshold. This TS copy is a fast pre-filter only; the SQL claim is
 * authoritative (it re-reads both numbers under the settings-row lock).
 */
export type RechargeGateReason = 'eligible' | 'sufficient' | 'chatgpt_caused';
export function rechargeGate(balance: number, chatgptSpend: number, threshold: number): RechargeGateReason {
  const b = Number(balance) || 0;
  const s = Number(chatgptSpend) || 0;
  if (b >= threshold) return 'sufficient';
  if (b + s >= threshold) return 'chatgpt_caused';
  return 'eligible';
}

/**
 * Balance + ChatGPT-attributed spend for the gate. Throws on a read error: a payment
 * decision must never be made from an unknown number (fail CLOSED — no charge).
 */
async function getRechargeBalance(email: string): Promise<{ balance: number; chatgptSpend: number }> {
  const { data, error } = await getWriteClient()
    .from('mcp_credit_balance')
    .select('balance, chatgpt_spend_since_recharge')
    .eq('user_email', email)
    .maybeSingle();
  if (error) throw new Error(`getRechargeBalance failed: ${error.message}`);
  const row = data as { balance: number; chatgpt_spend_since_recharge: number } | null;
  return { balance: Number(row?.balance ?? 0), chatgptSpend: Number(row?.chatgpt_spend_since_recharge ?? 0) };
}

export interface RechargeOutcome {
  charged: boolean;
  credits?: number;
  newBalance?: number;
  reason?: string; // when not charged: 'disabled' | 'sufficient' | 'chatgpt_caused' | 'debounced' | 'daily_cap' | 'declined' | ...
}

async function markSuccess(email: string): Promise<void> {
  const { error } = await getWriteClient()
    .from('mcp_autorecharge')
    .update({ last_recharge_at: new Date().toISOString(), consecutive_failures: 0, updated_at: new Date().toISOString() })
    .eq('user_email', email.toLowerCase());
  if (error) {
    console.error(`[mcp:autorecharge] markSuccess DB update failed for ${email}:`, error.message);
  }
}

async function markFailure(email: string, settings: AutoRechargeSettings, detail: string): Promise<void> {
  const failures = settings.consecutiveFailures + 1;
  const paused = failures >= MAX_FAILURES;
  await getWriteClient()
    .from('mcp_autorecharge')
    .update({ consecutive_failures: failures, paused, updated_at: new Date().toISOString() })
    .eq('user_email', email.toLowerCase());
  console.error(`[mcp:autorecharge] charge failed for ${email} (${detail}); failures=${failures} paused=${paused}`);
  if (paused) {
    await sendEmail({
      to: email,
      subject: 'Mindy auto-recharge paused — update your card',
      emailType: 'mcp_autorecharge',
      transactional: true,
      html: `<div style="font-family:sans-serif;color:#222;max-width:520px">
        <p>Hi,</p>
        <p>We tried to top up your Mindy MCP credits automatically, but your card was declined
        ${settings.cardBrand ? `(${settings.cardBrand} ····${settings.cardLast4})` : ''}.
        Auto-recharge is now <strong>paused</strong> so we don't keep retrying.</p>
        <p>Update your card to turn it back on: <a href="https://getmindy.ai/mcp">getmindy.ai/mcp</a></p>
        <p>Your existing credits are unaffected.</p>
        <p>— The Mindy team</p></div>`,
      text: `We couldn't auto-recharge your Mindy MCP credits (card declined). Auto-recharge is paused. Update your card at https://getmindy.ai/mcp`,
    }).catch(() => {});
  }
}

async function settleSucceededPaymentIntent(
  user: string,
  pi: Stripe.PaymentIntent,
  attempt: PendingAutoRechargeAttempt,
  opts: { reconciled?: boolean } = {},
): Promise<RechargeOutcome> {
  // Phase 2: The card HAS been charged (pi.status === 'succeeded'). Never call markFailure()
  // or send a "card declined" email if a post-charge DB/email step throws — the Stripe
  // payment_intent.succeeded webhook backstop grants the same pi.id idempotently, and keeping
  // the persisted pending attempt prevents a second PaymentIntent if the webhook is delayed.
  let applied = false;
  let newBalance: number | undefined;
  try {
    const grant = await applyCreditOnce(pi.id, user, attempt.credits, 'auto_recharge');
    applied = grant.applied;
    newBalance = grant.newBalance;
  } catch (err) {
    console.error(
      `[mcp:autorecharge] charge SUCCEEDED (pi ${pi.id}) for ${user} but inline applyCreditOnce failed; webhook backstop will grant:`,
      err instanceof Error ? err.message : String(err),
    );
    // Keep the pending attempt stamped with pi.id ONLY if the slot still belongs to this attemptId
    // so a delayed completion for attempt A cannot resurrect A or overwrite a newer attempt B.
    try {
      await stampPendingAttemptPaymentIntent(attempt, pi.id);
    } catch (kvErr) {
      console.error(`[mcp:autorecharge] failed to stamp paymentIntentId ${pi.id} on pending attempt:`, kvErr);
    }
    try {
      await markSuccess(user);
    } catch (msErr) {
      console.error(`[mcp:autorecharge] markSuccess failed after pi ${pi.id}:`, msErr);
    }
    return { charged: true, credits: attempt.credits, reason: 'grant_pending_webhook' };
  }

  await clearPendingAutoRechargeAttempt(user, attempt.attemptId);

  if (opts.reconciled && !applied) {
    // The delayed webhook already granted credits for this PaymentIntent; pending attempt is now cleared.
    console.log(`[mcp:autorecharge] reconciled already-granted pi ${pi.id} for ${user} (balance=${newBalance})`);
    return { charged: false, newBalance, reason: 'reconciled_already_granted' };
  }

  try {
    await markSuccess(user);
  } catch (err) {
    console.error(`[mcp:autorecharge] markSuccess failed after pi ${pi.id}:`, err);
  }

  console.log(`[mcp:autorecharge] ${user} +${attempt.credits} → ${newBalance} (pi ${pi.id})`);
  // Receipt only on the real grant (the webhook backstop grants the SAME pi.id →
  // applied=false there, so exactly one receipt fires). Never blocks or negates the grant.
  if (applied && newBalance !== undefined) {
    try {
      await sendCreditReceiptEmail({
        email: user,
        kind: 'auto_recharge',
        credits: attempt.credits,
        newBalance,
        amountUsd: attempt.amountCents / 100,
        reference: pi.id,
      });
    } catch (err) {
      console.error(`[mcp:autorecharge] receipt email failed after pi ${pi.id}:`, err);
    }
  }
  return { charged: true, credits: attempt.credits, newBalance };
}

type ReconcileDecision =
  | { action: 'done'; outcome: RechargeOutcome }
  | { action: 'reuse'; attempt: PendingAutoRechargeAttempt }
  | { action: 'new_attempt' };

type AttemptLookupResult =
  | { complete: true; pi: Stripe.PaymentIntent | null }
  | { complete: false; pi: null };

async function findAttemptPaymentIntent(
  stripe: Stripe,
  pending: PendingAutoRechargeAttempt,
): Promise<AttemptLookupResult> {
  if (pending.paymentIntentId) {
    return { complete: true, pi: await stripe.paymentIntents.retrieve(pending.paymentIntentId) };
  }
  const createdGte = Math.max(0, Math.floor(pending.createdAt / 1000) - 60);
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_RECONCILE_PAGES; page++) {
    const list = await stripe.paymentIntents.list({
      customer: pending.customerId,
      created: { gte: createdGte },
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    const data = list.data ?? [];
    const hit = data.find((pi) => pi.metadata?.attempt_id === pending.attemptId);
    if (hit) return { complete: true, pi: hit };
    if (!list.has_more) return { complete: true, pi: null };
    const lastId = data[data.length - 1]?.id;
    if (!lastId || lastId === startingAfter) {
      return { complete: false, pi: null };
    }
    startingAfter = lastId;
  }
  return { complete: false, pi: null };
}

async function reconcilePendingAttempt(
  stripe: Stripe,
  user: string,
  settings: AutoRechargeSettings,
  pending: PendingAutoRechargeAttempt,
): Promise<ReconcileDecision> {
  let lookup: AttemptLookupResult;
  try {
    lookup = await findAttemptPaymentIntent(stripe, pending);
  } catch (err) {
    console.error(
      `[mcp:autorecharge] failed to reconcile pending attempt ${pending.attemptId} for ${user}; failing closed:`,
      err instanceof Error ? err.message : String(err),
    );
    return { action: 'done', outcome: { charged: false, reason: 'reconcile_error' } };
  }

  if (!lookup.complete) {
    console.error(
      `[mcp:autorecharge] incomplete paymentIntents.list reconciliation for ${pending.attemptId} (${user}); leaving attempt pending`,
    );
    return { action: 'done', outcome: { charged: false, reason: 'attempt_pending' } };
  }

  const matchedPi = lookup.pi;
  if (matchedPi) {
    if (matchedPi.status === 'succeeded') {
      const outcome = await settleSucceededPaymentIntent(user, matchedPi, pending, { reconciled: true });
      return { action: 'done', outcome };
    }
    if (matchedPi.status === 'processing') {
      if (!pending.paymentIntentId) {
        try {
          await stampPendingAttemptPaymentIntent(pending, matchedPi.id);
        } catch (kvErr) {
          console.error(`[mcp:autorecharge] failed to stamp processing pi ${matchedPi.id}:`, kvErr);
        }
      }
      return { action: 'done', outcome: { charged: false, reason: 'attempt_pending' } };
    }
    if (matchedPi.status === 'requires_payment_method' || matchedPi.status === 'requires_action') {
      await clearPendingAutoRechargeAttempt(user, pending.attemptId);
      await markFailure(user, settings, `status=${matchedPi.status}`);
      return { action: 'done', outcome: { charged: false, reason: matchedPi.status } };
    }
    if (matchedPi.status === 'canceled') {
      await clearPendingAutoRechargeAttempt(user, pending.attemptId);
      return { action: 'done', outcome: { charged: false, reason: 'canceled' } };
    }
    // Any other non-terminal state: never create a second PaymentIntent.
    return { action: 'done', outcome: { charged: false, reason: 'attempt_pending' } };
  }

  // Complete Stripe lookup confirmed no PaymentIntent exists yet for this attempt.
  // Within Stripe's 24h idempotency window (and while customer + payment method match), reuse the
  // SAME attemptId as Stripe's idempotencyKey so even a momentarily-unindexed prior charge returns
  // the original PaymentIntent instead of double-charging.
  const withinIdempotencyWindow = Date.now() - pending.createdAt < STRIPE_IDEMPOTENCY_WINDOW_MS;
  const samePaymentTarget =
    pending.customerId === settings.stripeCustomerId &&
    pending.paymentMethodId === settings.stripePaymentMethodId;
  if (withinIdempotencyWindow && samePaymentTarget) {
    return { action: 'reuse', attempt: pending };
  }

  // Past Stripe's 24h idempotency window or payment target changed, AND complete paginated lookup
  // confirmed no PI exists for this attempt. Safe to clear and create a new attempt.
  await clearPendingAutoRechargeAttempt(user, pending.attemptId);
  return { action: 'new_attempt' };
}

/**
 * The engine. Reads settings → verifies the balance is actually low → atomically CLAIMS
 * a recharge slot → reconciles any uncertain prior attempt → persists an attempt identifier
 * (reused as Stripe idempotencyKey) → charges the saved card off-session → grants credits
 * (idempotent by PaymentIntent id). No-ops safely if disabled, funded, debounced, capped, or paused.
 * Never throws — returns a RechargeOutcome; callers (after()/cron) just log it.
 */
export async function maybeAutoRecharge(email: string): Promise<RechargeOutcome> {
  const user = email.toLowerCase();
  try {
    const settings = await getAutoRecharge(user);
    if (!settings.enabled || settings.paused) return { charged: false, reason: settings.paused ? 'paused' : 'disabled' };
    if (!settings.hasCard || !settings.stripeCustomerId || !settings.stripePaymentMethodId) {
      return { charged: false, reason: 'no_card' };
    }
    const { balance, chatgptSpend } = await getRechargeBalance(user);
    const gate = rechargeGate(balance, chatgptSpend, settings.thresholdCredits);
    if (gate !== 'eligible') return { charged: false, reason: gate };

    // Atomic claim — the concurrency + debounce + daily-cap guard.
    const { data: claimRows, error: claimError } = await getWriteClient().rpc('mcp_autorecharge_claim', {
      p_user: user,
      p_debounce_seconds: DEBOUNCE_SECONDS,
      p_daily_cap: DAILY_CAP,
    });
    if (claimError) {
      console.error(`[mcp:autorecharge] claim RPC failed for ${user}:`, claimError.message);
      return { charged: false, reason: 'claim_error' };
    }
    const claim = Array.isArray(claimRows) ? claimRows[0] : claimRows;
    if (!claim?.claimed) return { charged: false, reason: claim?.reason ?? 'not_claimed' };

    const stripe = getStripe();

    // Reconcile any persisted uncertain/in-flight attempt BEFORE creating a new PaymentIntent (#3130).
    let pending: PendingAutoRechargeAttempt | null;
    try {
      pending = await readPendingAttempt(user);
    } catch (kvErr) {
      console.error(`[mcp:autorecharge] failed to read pending attempt store for ${user}; failing closed:`, kvErr);
      return { charged: false, reason: 'attempt_store_error' };
    }

    let attempt: PendingAutoRechargeAttempt | null = null;
    if (pending) {
      const decision = await reconcilePendingAttempt(stripe, user, settings, pending);
      if (decision.action === 'done') return decision.outcome;
      if (decision.action === 'reuse') attempt = decision.attempt;
    }

    if (!attempt) {
      const pack = packFor(settings.refillPackage);
      attempt = {
        attemptId: `autorecharge_${randomUUID()}`,
        userEmail: user,
        customerId: settings.stripeCustomerId,
        paymentMethodId: settings.stripePaymentMethodId,
        packageId: pack.id,
        credits: pack.credits,
        amountCents: Math.round(pack.usd * 100),
        createdAt: Date.now(),
      };
      try {
        const created = await createPendingAttempt(attempt);
        if (!created) {
          console.error(`[mcp:autorecharge] concurrent pending attempt already exists for ${user}; failing closed`);
          return { charged: false, reason: 'attempt_pending' };
        }
      } catch (kvErr) {
        console.error(`[mcp:autorecharge] failed to persist attempt ${attempt.attemptId} for ${user}; failing closed:`, kvErr);
        return { charged: false, reason: 'attempt_store_error' };
      }
    }

    // Phase 1: Charge the saved card via Stripe using the persisted attemptId as idempotencyKey.
    // ONLY affirmative card-failure evidence should increment consecutive_failures, pause
    // auto-recharge, or email "card declined".
    let pi: Stripe.PaymentIntent;
    try {
      pi = await stripe.paymentIntents.create(
        {
          amount: attempt.amountCents,
          currency: 'usd',
          customer: attempt.customerId,
          payment_method: attempt.paymentMethodId,
          off_session: true,
          confirm: true,
          metadata: {
            type: MCP_AUTORECHARGE_PI_TYPE,
            user_email: user,
            package: attempt.packageId,
            credits: String(attempt.credits),
            attempt_id: attempt.attemptId,
          },
          description: `Mindy MCP auto-recharge — ${attempt.credits} credits`,
        },
        { idempotencyKey: attempt.attemptId },
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (isAffirmativeCardFailure(err)) {
        await clearPendingAutoRechargeAttempt(user, attempt.attemptId);
        await markFailure(user, settings, detail);
        return { charged: false, reason: 'declined' };
      }
      // Non-card or ambiguous exception (auth/permission/config/transport/5xx/rate-limit/unknown):
      // keep the persisted pending attempt for reconciliation & idempotent retry, and never mark
      // the customer's card declined, pause auto-recharge, or send a decline email (#3130).
      const errType = typeof err === 'object' && err !== null && 'type' in err ? String((err as { type?: unknown }).type) : 'Error';
      console.error(`[mcp:autorecharge] non-card Stripe/runtime error (${errType}) for ${user} (not marking declined; keeping attempt ${attempt.attemptId}): ${detail}`);
      return { charged: false, reason: 'stripe_error' };
    }

    if (pi.status === 'succeeded') {
      return settleSucceededPaymentIntent(user, pi, attempt);
    }
    if (pi.status === 'processing') {
      try {
        await stampPendingAttemptPaymentIntent(attempt, pi.id);
      } catch (kvErr) {
        console.error(`[mcp:autorecharge] failed to stamp processing pi ${pi.id}:`, kvErr);
      }
      return { charged: false, reason: 'processing' };
    }
    if (pi.status === 'requires_payment_method' || pi.status === 'requires_action') {
      await clearPendingAutoRechargeAttempt(user, attempt.attemptId);
      await markFailure(user, settings, `status=${pi.status}`);
      return { charged: false, reason: pi.status };
    }
    if (pi.status === 'canceled') {
      await clearPendingAutoRechargeAttempt(user, attempt.attemptId);
    }
    console.error(`[mcp:autorecharge] unexpected non-succeeded PI status=${pi.status} for ${user} (pi ${pi.id}; not marking card declined)`);
    return { charged: false, reason: pi.status };
  } catch (err) {
    console.error('[mcp:autorecharge] maybeAutoRecharge error', user, err);
    return { charged: false, reason: 'error' };
  }
}

/**
 * Emails of users who are enabled, not paused, have a card, and pass rechargeGate()
 * (below threshold AND below it even with ChatGPT-attributed spend added back). A read
 * error THROWS so the cron fails loudly instead of reporting "0 candidates" as success.
 */
export async function listRechargeCandidates(limit = 200): Promise<string[]> {
  const { data: settings, error: settingsError } = await getWriteClient()
    .from('mcp_autorecharge')
    .select('user_email, threshold_credits')
    .eq('enabled', true)
    .eq('paused', false)
    .not('stripe_payment_method_id', 'is', null)
    .limit(limit);
  if (settingsError) throw new Error(`listRechargeCandidates(settings) failed: ${settingsError.message}`);
  if (!settings?.length) return [];
  const emails = (settings as { user_email: string; threshold_credits: number }[]).map((s) => s.user_email);
  const { data: balances, error: balancesError } = await getWriteClient()
    .from('mcp_credit_balance')
    .select('user_email, balance, chatgpt_spend_since_recharge')
    .in('user_email', emails);
  if (balancesError) throw new Error(`listRechargeCandidates(balances) failed: ${balancesError.message}`);
  type BalRow = { user_email: string; balance: number; chatgpt_spend_since_recharge: number };
  const balByEmail = new Map((balances as BalRow[] | null ?? []).map((b) => [b.user_email, b]));
  return (settings as { user_email: string; threshold_credits: number }[])
    .filter((s) => {
      const b = balByEmail.get(s.user_email);
      return rechargeGate(b?.balance ?? 0, b?.chatgpt_spend_since_recharge ?? 0, s.threshold_credits) === 'eligible';
    })
    .map((s) => s.user_email);
}
