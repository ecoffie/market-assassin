/**
 * Signup Event Logging
 *
 * Enterprise-grade signup funnel tracking for health monitoring.
 *
 * Usage:
 *   import { logSignupEvent, SignupEventType, SignupStep } from '@/lib/signup-events';
 *
 *   await logSignupEvent({
 *     eventType: SignupEventType.SIGNUP_STARTED,
 *     source: 'free-signup',
 *     userEmail: email,
 *   });
 */

import { after } from 'next/server';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

// Event types
export enum SignupEventType {
  SIGNUP_STARTED = 'signup_started',
  STEP_STARTED = 'step_started',
  STEP_COMPLETED = 'step_completed',
  SIGNUP_COMPLETED = 'signup_completed',
  SIGNUP_FAILED = 'signup_failed',
  /**
   * The account's FIRST verified sign-in (any door: email setup-password, password, Google, Microsoft,
   * magic link). Recorded once per account (partial unique index, migration 20261114_signup_events_account_verified).
   * This is the registration count the activation dashboard uses: signup_completed only means a setup
   * email was sent or an alert profile was saved, and neither proves a person reached the product.
   */
  ACCOUNT_VERIFIED = 'account_verified',
  /**
   * A person REGISTERED for Mindy Day — the top of the lead-magnet→trial funnel (scorecard lever 10,
   * `lead_to_trial`). Emitted server-side from /api/mindy-launch/send-confirmation, which the external
   * funnels project (govcongiants.com /api/lead, source=mindy-launch) calls right after recording the
   * signup. Distinct from free_account_created (a Mindy account) and signup_completed (the generic
   * funnel event): this is a lead-magnet capture, not a product account. Recorded once per email.
   */
  MINDY_DAY_REGISTERED = 'mindy_day_registered',
  /**
   * A FREE Mindy account was created — the top of the free→trial funnel (scorecard lever 9,
   * `free_to_trial`). Emitted server-side on the invite branch of /api/auth/mi-signup, where a NEW
   * auth user is created (link_type 'invite'). Distinct from signup_completed (which also fires on
   * the same branch but is the generic funnel event) and from account_verified (which fires on the
   * first sign-in). Recorded once per email.
   */
  FREE_ACCOUNT_CREATED = 'free_account_created',
  /**
   * A paid Mindy trial STARTED — the bottom of the free→trial and lead-magnet→trial funnels (scorecard
   * levers 9 and 10) and the top of trial→paid (lever 5). Emitted server-side from the Stripe webhook
   * when a Mindy-app subscription enters `trialing` with a `trial_start`. Recorded once per Stripe
   * subscription (idempotent on subscription id). NOT the free tier: a free account is free_account_created,
   * not a trial. The trial is the Stripe `trialing` period on a Pro/Team plan.
   */
  TRIAL_STARTED = 'trial_started',
  /**
   * A checkout was STARTED — the user's intent to buy reached our server (Phase 2: log each
   * checkout step so the scorecard can see where trial-starters drop off). Fired server-side from
   * the /checkout/<product> redirect and the /api/checkout/pro-credits and /api/checkout/team-seats
   * routes when a Stripe Checkout Session is created. Paired with trial_started (the Stripe webhook)
   * to measure the checkout → trial conversion gap. event_type is unconstrained TEXT — no migration.
   */
  CHECKOUT_STARTED = 'checkout_started',
}

// Wizard steps
export enum SignupStep {
  EMAIL = 'email',
  BUSINESS_DESCRIPTION = 'business_description',
  INDUSTRIES = 'industries',
  AGENCIES = 'agencies',
  GEOGRAPHY = 'geography',
  DELIVERY = 'delivery',
}

// Error types for categorization
export enum SignupErrorType {
  AUTH_FAILED = 'auth_failed',
  VALIDATION_FAILED = 'validation_failed',
  API_ERROR = 'api_error',
  TIMEOUT = 'timeout',
  NETWORK_ERROR = 'network_error',
  DATABASE_ERROR = 'database_error',
  UNKNOWN = 'unknown',
}

// Event status. 'skipped' = not a signup at all (for example an EXISTING account re-saving its alert
// profile without signing in). It is excluded from the failure rate, which counts status = 'failed'.
export type SignupEventStatus = 'success' | 'failed' | 'skipped';

// Event interface
export interface SignupEvent {
  eventType: SignupEventType;
  step?: SignupStep | string;
  status?: SignupEventStatus;
  sessionId?: string;
  userEmail?: string;
  ipAddress?: string;
  userAgent?: string;
  errorType?: SignupErrorType | string;
  errorMessage?: string;
  source?: string;
  referrer?: string;
  metadata?: Record<string, unknown>;
}

// Singleton Supabase client for events
let supabase: SupabaseClient | null = null;

function getSupabase(): SupabaseClient {
  if (!supabase) {
    supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return supabase;
}

/**
 * Log a signup event to the database
 *
 * This is non-blocking and won't throw errors - it logs failures silently
 * to avoid disrupting the user experience.
 */
export async function logSignupEvent(event: SignupEvent): Promise<string | null> {
  try {
    const db = getSupabase();

    const { data, error } = await db
      .from('signup_events')
      .insert({
        event_type: event.eventType,
        step: event.step || null,
        status: event.status || 'success',
        session_id: event.sessionId || null,
        user_email: event.userEmail?.toLowerCase() || null,
        ip_address: event.ipAddress || null,
        user_agent: event.userAgent || null,
        error_type: event.errorType || null,
        error_message: event.errorMessage || null,
        source: event.source || null,
        referrer: event.referrer || null,
        metadata: event.metadata || {},
      })
      .select('id')
      .single();

    if (error) {
      // Log but don't throw - monitoring shouldn't break signup
      console.error('[SignupEvent] Failed to log event:', error.message);
      return null;
    }

    return data?.id || null;
  } catch (err) {
    // Silently fail - don't break signup for monitoring
    console.error('[SignupEvent] Exception:', err);
    return null;
  }
}

/**
 * Classify an error into a SignupErrorType
 */
export function classifySignupError(error: Error | unknown): SignupErrorType {
  if (!error) return SignupErrorType.UNKNOWN;

  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();

  if (message.includes('unauthorized') || message.includes('auth') || message.includes('401')) {
    return SignupErrorType.AUTH_FAILED;
  }
  if (message.includes('validation') || message.includes('invalid') || message.includes('required')) {
    return SignupErrorType.VALIDATION_FAILED;
  }
  if (message.includes('timeout') || message.includes('timed out')) {
    return SignupErrorType.TIMEOUT;
  }
  if (message.includes('network') || message.includes('fetch') || message.includes('connection')) {
    return SignupErrorType.NETWORK_ERROR;
  }
  if (message.includes('database') || message.includes('supabase') || message.includes('postgres')) {
    return SignupErrorType.DATABASE_ERROR;
  }
  if (message.includes('api') || message.includes('500') || message.includes('502') || message.includes('503')) {
    return SignupErrorType.API_ERROR;
  }

  return SignupErrorType.UNKNOWN;
}

/**
 * Extract IP address from request headers
 */
export function extractIpAddress(request: Request): string | undefined {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  const realIp = request.headers.get('x-real-ip');
  if (realIp) {
    return realIp;
  }
  return undefined;
}

/**
 * Extract user agent from request
 */
export function extractUserAgent(request: Request): string | undefined {
  return request.headers.get('user-agent') || undefined;
}

/**
 * Helper: Log signup started event
 */
export async function logSignupStarted(
  source: string,
  email?: string,
  request?: Request
): Promise<string | null> {
  return logSignupEvent({
    eventType: SignupEventType.SIGNUP_STARTED,
    source,
    userEmail: email,
    ipAddress: request ? extractIpAddress(request) : undefined,
    userAgent: request ? extractUserAgent(request) : undefined,
  });
}

/**
 * Helper: Log signup completed event
 */
export async function logSignupCompleted(
  source: string,
  email: string,
  metadata?: Record<string, unknown>
): Promise<string | null> {
  return logSignupEvent({
    eventType: SignupEventType.SIGNUP_COMPLETED,
    status: 'success',
    source,
    userEmail: email,
    metadata,
  });
}

/**
 * Helper: Log signup failed event
 */
export async function logSignupFailed(
  source: string,
  error: Error | unknown,
  email?: string,
  step?: SignupStep | string
): Promise<string | null> {
  const errorType = classifySignupError(error);
  const errorMessage = error instanceof Error ? error.message : String(error);

  return logSignupEvent({
    eventType: SignupEventType.SIGNUP_FAILED,
    status: 'failed',
    step,
    source,
    userEmail: email,
    errorType,
    errorMessage: errorMessage.substring(0, 500), // Truncate long messages
  });
}

/**
 * Helper: Log step completion
 */
export async function logStepCompleted(
  step: SignupStep | string,
  source: string,
  email?: string
): Promise<string | null> {
  return logSignupEvent({
    eventType: SignupEventType.STEP_COMPLETED,
    step,
    status: 'success',
    source,
    userEmail: email,
  });
}

/**
 * An existing account reached a signup form while signed out. That is a redirect to sign-in, not a failed
 * signup: logging it as 'failed' made October/November look like 87% of signups failing (2026-11-14 audit:
 * all 135 failures since 2026-10-01 were sign_in_required from accounts that already existed).
 */
export async function logExistingAccountRedirect(source: string, email?: string): Promise<string | null> {
  return logSignupEvent({
    eventType: SignupEventType.SIGNUP_FAILED,
    status: 'skipped',
    source,
    userEmail: email,
    errorType: 'existing_account',
    errorMessage: 'sign_in_required',
  });
}

// ── Verified registration ────────────────────────────────────────────────────────────────────────

/** Only accounts created this recently are recorded, so a session refresh months later never writes. */
export const ACCOUNT_VERIFIED_WINDOW_DAYS = 30;

export type AccountVerifiedDecision = 'record' | 'invalid_email' | 'unknown_created_at' | 'outside_window';

export function accountVerifiedDecision(
  email: string | null | undefined,
  accountCreatedAt: string | null | undefined,
  now: Date = new Date(),
): AccountVerifiedDecision {
  const e = String(email || '').trim().toLowerCase();
  if (!e.includes('@') || e.startsWith('anon:')) return 'invalid_email';
  const created = Date.parse(String(accountCreatedAt || ''));
  // Unknown creation time: never assume the account is new.
  if (!Number.isFinite(created)) return 'unknown_created_at';
  if (now.getTime() - created > ACCOUNT_VERIFIED_WINDOW_DAYS * 86_400_000) return 'outside_window';
  return 'record';
}

export type AccountVerifiedOutcome = AccountVerifiedDecision | 'recorded' | 'already_recorded' | 'error';

/**
 * Record the account's first verified sign-in. Idempotent: a prior row short-circuits, and the partial unique
 * index makes a concurrent duplicate fail with 23505, which is treated as already recorded. Never throws.
 */
export async function recordAccountVerified(
  p: { email: string; accountCreatedAt: string | null | undefined; channel: string },
  opts: { db?: SupabaseClient; now?: Date } = {},
): Promise<AccountVerifiedOutcome> {
  const decision = accountVerifiedDecision(p.email, p.accountCreatedAt, opts.now);
  if (decision !== 'record') return decision;
  const email = p.email.trim().toLowerCase();
  try {
    const db = opts.db ?? getSupabase();
    const { data: prior, error: priorErr } = await db
      .from('signup_events')
      .select('id')
      .eq('event_type', SignupEventType.ACCOUNT_VERIFIED)
      .eq('user_email', email)
      .limit(1);
    if (priorErr) {
      console.error('[SignupEvent] account_verified lookup failed:', priorErr.message);
      return 'error';
    }
    if (prior && prior.length > 0) return 'already_recorded';
    const { error } = await db.from('signup_events').insert({
      event_type: SignupEventType.ACCOUNT_VERIFIED,
      status: 'success',
      user_email: email,
      source: p.channel,
      metadata: { channel: p.channel, account_created_at: p.accountCreatedAt },
    });
    if (error) {
      if ((error as { code?: string }).code === '23505') return 'already_recorded';
      console.error('[SignupEvent] account_verified insert failed:', error.message);
      return 'error';
    }
    return 'recorded';
  } catch (err) {
    console.error('[SignupEvent] account_verified exception:', (err as Error)?.message);
    return 'error';
  }
}

/** Fire-and-forget beside sign-in (after() keeps it alive past the response, like the registration grant). */
export function scheduleAccountVerified(email: string, accountCreatedAt: string | null | undefined, channel: string): void {
  if (accountVerifiedDecision(email, accountCreatedAt) !== 'record') return;
  const run = () => recordAccountVerified({ email, accountCreatedAt, channel }).then(() => undefined);
  try { after(run); } catch { void run(); }
}

// ── Free account created → trial started funnel (scorecard levers 9 & 10) ────────────────────────
//
// Two server-side events that close the free→trial and lead-magnet→trial blind spots. Both write to
// signup_events (event_type is unconstrained TEXT — no migration). The scorecard computes the rates;
// these events only record that a step happened. One row per account (free) / per subscription (trial).

/**
 * Whether the /api/auth/mi-signup invite branch represents a NEW free account being created.
 * `invite` = a brand-new auth user; `recovery` = the address already had an account (a returning person,
 * not a new signup). Only an invite is a free_account_created.
 */
export function shouldRecordFreeAccountCreated(linkType: string | undefined | null): boolean {
  return linkType === 'invite';
}

export type FreeAccountCreatedOutcome = 'recorded' | 'already_recorded' | 'error' | 'skipped';

/**
 * Record a free_account_created event. Idempotent on email: a prior row short-circuits, so a retried
 * invite within the rate-limit window writes one row, not two. Never throws; never blocks the response
 * (the route fire-and-forgets it).
 */
export async function recordFreeAccountCreated(
  p: { email: string; source: string; metadata?: Record<string, unknown> },
  opts: { db?: SupabaseClient; now?: Date } = {},
): Promise<FreeAccountCreatedOutcome> {
  const email = p.email.trim().toLowerCase();
  if (!email.includes('@') || email.startsWith('anon:')) return 'skipped';
  try {
    const db = opts.db ?? getSupabase();
    const { data: prior, error: priorErr } = await db
      .from('signup_events')
      .select('id')
      .eq('event_type', SignupEventType.FREE_ACCOUNT_CREATED)
      .eq('user_email', email)
      .limit(1);
    if (priorErr) {
      console.error('[SignupEvent] free_account_created lookup failed:', priorErr.message);
      return 'error';
    }
    if (prior && prior.length > 0) return 'already_recorded';
    const { error } = await db.from('signup_events').insert({
      event_type: SignupEventType.FREE_ACCOUNT_CREATED,
      status: 'success',
      user_email: email,
      source: p.source,
      metadata: p.metadata ?? {},
    });
    if (error) {
      console.error('[SignupEvent] free_account_created insert failed:', error.message);
      return 'error';
    }
    return 'recorded';
  } catch (err) {
    console.error('[SignupEvent] free_account_created exception:', (err as Error)?.message);
    return 'error';
  }
}

/** Fire-and-forget from the invite branch of /api/auth/mi-signup. Never changes the response. */
export function scheduleFreeAccountCreated(
  email: string,
  source: string,
  metadata?: Record<string, unknown>,
): void {
  const run = () => recordFreeAccountCreated({ email, source, metadata }).then(() => undefined);
  try { after(run); } catch { void run(); }
}

/**
 * The shape of a Stripe subscription as seen by the decision. Only the fields the decision reads, so
 * the webhook can pass a narrow slice and the test can build a minimal stub.
 */
export interface TrialSubscriptionSlice {
  id: string;
  /** Stripe subscription status ('active', 'trialing', 'canceled', …). Kept loose (string) so this
   *  module never imports the Stripe client; the webhook passes a narrow slice. */
  status: string;
  /** Unix seconds, or null/undefined when Stripe did not set one. A subscription without a trial_start
   *  is NOT a trial start, even if status is trialing (it may have been created directly active). */
  trial_start: number | null | undefined;
  trial_end?: number | null | undefined;
}

/**
 * Whether a Stripe subscription event represents a paid trial STARTING. `trialing` with a `trial_start`
 * is the start of a paid trial period on a Pro/Team plan. An active subscription, a trialing one
 * without a trial_start, a canceled/ended one, or any non-trialing status is not a trial start.
 */
export function shouldRecordTrialStarted(sub: TrialSubscriptionSlice): boolean {
  return sub.status === 'trialing' && sub.trial_start != null && Number.isFinite(Number(sub.trial_start));
}

export type TrialStartedOutcome = 'recorded' | 'already_recorded' | 'error' | 'skipped';

/**
 * Record a trial_started event. Called from the active Stripe webhook (/api/stripe-webhook) on a trial
 * checkout.session.completed. Idempotent on the Stripe subscription id (stored in metadata), so a Stripe
 * redelivery of the same checkout writes one row, not many. The email is the checkout's customer email;
 * when it is missing, the row is still written with the customer id in metadata so the scorecard can
 * join later. Never throws.
 */
export async function recordTrialStarted(
  p: {
    email: string | null;
    subscriptionId: string;
    customerId: string | null;
    /** Unix seconds, for the metadata trail. */
    trialStart: number | null | undefined;
    trialEnd?: number | null | undefined;
    source?: string;
  },
  opts: { db?: SupabaseClient } = {},
): Promise<TrialStartedOutcome> {
  if (!p.subscriptionId) return 'skipped';
  try {
    const db = opts.db ?? getSupabase();
    const { data: prior, error: priorErr } = await db
      .from('signup_events')
      .select('id')
      .eq('event_type', SignupEventType.TRIAL_STARTED)
      .eq('metadata->>subscription_id', p.subscriptionId)
      .limit(1);
    if (priorErr) {
      console.error('[SignupEvent] trial_started lookup failed:', priorErr.message);
      return 'error';
    }
    if (prior && prior.length > 0) return 'already_recorded';
    const trialStartMs = p.trialStart != null ? Number(p.trialStart) * 1000 : null;
    const trialEndMs = p.trialEnd != null ? Number(p.trialEnd) * 1000 : null;
    const { error } = await db.from('signup_events').insert({
      event_type: SignupEventType.TRIAL_STARTED,
      status: 'success',
      user_email: p.email?.trim().toLowerCase() || null,
      source: p.source ?? 'stripe',
      metadata: {
        subscription_id: p.subscriptionId,
        customer_id: p.customerId,
        trial_start: trialStartMs ? new Date(trialStartMs).toISOString() : null,
        trial_end: trialEndMs ? new Date(trialEndMs).toISOString() : null,
      },
    });
    if (error) {
      console.error('[SignupEvent] trial_started insert failed:', error.message);
      return 'error';
    }
    return 'recorded';
  } catch (err) {
    console.error('[SignupEvent] trial_started exception:', (err as Error)?.message);
    return 'error';
  }
}

// ── Checkout step logging (Phase 2: log each checkout step after "Start Trial") ──────────────────
//
// Fires a checkout_started event from each server-side checkout entry point. Paired with
// trial_started (the Stripe webhook) so the scorecard can measure the checkout → trial gap and
// see where trial-starters drop off. One row per checkout initiation — NOT idempotent (each
// checkout is a distinct event). Never throws; never changes the response (fire-and-forget).

export type CheckoutStartedOutcome = 'recorded' | 'error' | 'skipped';

/**
 * Record a checkout_started event. The `productId` identifies which plan was being checked out
 * (e.g. 'mindy-pro-monthly'). `metadata` carries billing interval, add-on id, the KV checkout
 * attribution id, and the source URL when available. Never throws.
 */
export async function recordCheckoutStarted(
  p: {
    productId: string;
    source?: string;
    userEmail?: string | null;
    metadata?: Record<string, unknown>;
  },
  opts: { db?: SupabaseClient } = {},
): Promise<CheckoutStartedOutcome> {
  if (!p.productId) return 'skipped';
  try {
    const db = opts.db ?? getSupabase();
    const { error } = await db.from('signup_events').insert({
      event_type: SignupEventType.CHECKOUT_STARTED,
      status: 'success',
      user_email: p.userEmail?.trim().toLowerCase() || null,
      source: p.source ?? null,
      metadata: { ...(p.metadata ?? {}), product_id: p.productId },
    });
    if (error) {
      console.error('[SignupEvent] checkout_started insert failed:', error.message);
      return 'error';
    }
    return 'recorded';
  } catch (err) {
    console.error('[SignupEvent] checkout_started exception:', (err as Error)?.message);
    return 'error';
  }
}

/** Fire-and-forget from a checkout entry point (after() keeps it alive past the redirect). */
export function scheduleCheckoutStarted(
  productId: string,
  source?: string,
  metadata?: Record<string, unknown>,
  userEmail?: string | null,
): void {
  if (!productId) return;
  const run = () => recordCheckoutStarted({ productId, source, metadata, userEmail }).then(() => undefined);
  try { after(run); } catch { void run(); }
}

// ── Mindy Day registered → trial started funnel (scorecard lever 10) ────────────────────────────
//
// A server-side event that records a Mindy Day registration — a lead-magnet capture, not a product
// account. The external funnels project (govcongiants.com /api/lead, source=mindy-launch) records the
// lead locally, then calls /api/mindy-launch/send-confirmation on getmindy.ai to send the save-the-date
// email. That call is the first server-side signal on this side that a registration happened. The event
// writes to signup_events, idempotent on email so a retried call writes one row, not many. The prior-row
// lookup handles retries; two OVERLAPPING calls both pass it, so the partial unique index
// signup_events_mindy_day_registered_once (20261215_signup_events_mindy_day_registered_once.sql) makes the
// losing insert fail with 23505, read below as already_recorded. Never throws, never blocks the response.

export type MindyDayRegisteredOutcome = 'recorded' | 'already_recorded' | 'error' | 'skipped';

/**
 * Record a mindy_day_registered event. Idempotent on email: a prior row short-circuits, so a retried
 * send-confirmation call writes one row, not two; a concurrent duplicate insert hits the partial unique
 * index (23505) and is reported as already_recorded. Never throws; never blocks the response.
 */
export async function recordMindyDayRegistered(
  p: { email: string; source?: string; metadata?: Record<string, unknown> },
  opts: { db?: SupabaseClient } = {},
): Promise<MindyDayRegisteredOutcome> {
  const email = p.email.trim().toLowerCase();
  if (!email.includes('@') || email.startsWith('anon:')) return 'skipped';
  try {
    const db = opts.db ?? getSupabase();
    const { data: prior, error: priorErr } = await db
      .from('signup_events')
      .select('id')
      .eq('event_type', SignupEventType.MINDY_DAY_REGISTERED)
      .eq('user_email', email)
      .limit(1);
    if (priorErr) {
      console.error('[SignupEvent] mindy_day_registered lookup failed:', priorErr.message);
      return 'error';
    }
    if (prior && prior.length > 0) return 'already_recorded';
    const { error } = await db.from('signup_events').insert({
      event_type: SignupEventType.MINDY_DAY_REGISTERED,
      status: 'success',
      user_email: email,
      source: p.source ?? 'mindy-launch',
      metadata: p.metadata ?? {},
    });
    if (error) {
      if ((error as { code?: string }).code === '23505') return 'already_recorded';
      console.error('[SignupEvent] mindy_day_registered insert failed:', error.message);
      return 'error';
    }
    return 'recorded';
  } catch (err) {
    console.error('[SignupEvent] mindy_day_registered exception:', (err as Error)?.message);
    return 'error';
  }
}

/** Fire-and-forget from /api/mindy-launch/send-confirmation. Never changes the response. */
export function scheduleMindyDayRegistered(
  email: string,
  metadata?: Record<string, unknown>,
): void {
  const run = () => recordMindyDayRegistered({ email, metadata }).then(() => undefined);
  try { after(run); } catch { void run(); }
}
