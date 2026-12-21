/**
 * Growth agent operations run by code (never by an LLM): the sweep (follow-up triggers + closing stale rows),
 * the sender (final checks + the actual email) and the approval step.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ResendSendError, sendEmail, UnapprovedSenderError } from '@/lib/send-email';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';
import { primaryItem } from '@/lib/billing/subscription-items';
import {
  BREAKER_FAILURES, blockIsFinal, bodyToHtml, decideSend, dunningStageDue, fillPlaceholders, parseDraft, typedValuesIn,
  actionLabels, firstNameOf, formatMoney, freeTrialNudgeDue, type Status, type Workflow,
  annualSavingsCents, companyDomainOf, expansionDue, expansionOfferFor,
  EXPANSION_ACTIVE_WINDOW_DAYS, EXPANSION_OFFER_STAGES, EXPANSION_REOFFER_DAYS,
} from './core';
import { isMindyTeamPriceId, isMindyTeamSubscription, proAnnualPriceCents, readLiveState, stillRelevant, type LiveState } from './live-state';
import {
  activeDaysWithin, bumpState, canContact, coworkersActiveOnDomain, distinctSolicitationsViewedBy, enqueue, getRow, lastActivityAt, listAllRowsSince, listAllWithStatus, logOutreach, otherRowSending, readState, recentEventTypes,
  setStatusFrom,
  type QueueRow,
} from './queue';

const APP_RETURN_URL = 'https://getmindy.ai/app';

// ─────────────────────────────────────────────────────────────────────────────
// Sweep (every 5 minutes from Hermes; `inactive` once a day)
// ─────────────────────────────────────────────────────────────────────────────

export interface SweepReport { closed: number; queued: string[]; skippedUnknown: number; errors: string[] }

export async function sweep(sb: SupabaseClient, stripe: Stripe, opts: { inactive: boolean; now?: Date }): Promise<SweepReport> {
  const now = opts.now ?? new Date();
  const report: SweepReport = { closed: 0, queued: [], skippedUnknown: 0, errors: [] };

  // 1 · Follow-up dunning stages for day-0 rows whose customer is still past due.
  // Rows from the last 35 days: enough for day-7 dunning and the 30-day inactivity de-dupe.
  // Read them ALL (paged): a capped read returned only the oldest 100, so newer customers never got follow-ups.
  const recovery = await listAllRowsSince(sb, 'recovery', new Date(now.getTime() - 35 * 86_400_000));
  const day0 = recovery.filter((r) => r.stage === 'dunning_day0' && r.stripe_customer && r.customer_email);
  for (const r of day0) {
    const stagesForCustomer = recovery.filter((x) => x.stripe_customer === r.stripe_customer && x.created_at >= r.created_at).map((x) => x.stage);
    const due = dunningStageDue(new Date(r.created_at), now, stagesForCustomer);
    if (!due) continue;
    try {
      const live = await readLiveState(stripe, r.stripe_customer!);
      if (!live.pastDue) continue;
      const res = await enqueue(sb, {
        workflow: 'recovery', stage: due, customer_email: r.customer_email, stripe_customer: r.stripe_customer,
        source_event_id: `sweep:${due}:${r.id}`,
        // Live amount only. Unknown stays null (never 0, never an older stored figure that may be stale).
        facts: { ...r.facts, stage: due, amount_due: formatMoney(live.amountDueCents, live.currency) },
      });
      if (res.inserted) report.queued.push(`${due} ${r.customer_email}`);
    } catch (e) {
      report.errors.push(`dunning ${r.id}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 2 · Close open rows whose reason is gone (paid / cancelled / upgraded) before a writer spends tokens on them.
  for (const r of recovery.filter((x) => x.status === 'new' && x.stripe_customer)) {
    try {
      const live = await readLiveState(stripe, r.stripe_customer!);
      if (!stillRelevant(r.workflow, r.stage, live) && (await setStatusFrom(sb, r.id, 'new', 'closed', 'no longer relevant (sweep)'))) report.closed++;
    } catch (e) {
      report.errors.push(`relevance ${r.id}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 3 · 14-day inactivity check-ins (once a day). Unknown activity is skipped, never treated as inactive.
  if (opts.inactive) {
    const cutoff = now.getTime() - 14 * 86_400_000;
    const recentInactive = new Set(
      recovery.filter((x) => x.stage === 'inactive_14d' && now.getTime() - new Date(x.created_at).getTime() < 30 * 86_400_000).map((x) => x.customer_email)
    );
    for await (const sub of stripe.subscriptions.list({ status: 'active', limit: 100, expand: ['data.customer'] })) {
      if (!isMindyAppSubscription(sub)) continue;
      const c = sub.customer as Stripe.Customer | Stripe.DeletedCustomer;
      if ((c as Stripe.DeletedCustomer).deleted) continue;
      const cust = c as Stripe.Customer;
      const email = (cust.email || '').toLowerCase();
      if (!email || recentInactive.has(email)) continue;
      const last = await lastActivityAt(sb, email);
      if (last === 'unknown' || last === null) { report.skippedUnknown++; continue; }
      if (last.getTime() > cutoff) continue;
      const types = await recentEventTypes(sb, email);
      const day = now.toISOString().slice(0, 10);
      const res = await enqueue(sb, {
        workflow: 'recovery', stage: 'inactive_14d', customer_email: email, stripe_customer: cust.id,
        source_event_id: `sweep:inactive_14d:${email}:${day}`,
        facts: {
          first_name: firstNameOf(cust.name), stage: 'inactive_14d',
          days_inactive: Math.floor((now.getTime() - last.getTime()) / 86_400_000),
          last_3_actions: types ? actionLabels(types) : [], actions_known: types !== null,
        },
      });
      if (res.inserted) report.queued.push(`inactive_14d ${email}`);
    }

    // 4 · Phase 3 expansion offers (once a day, same run). A failure here never stops the recovery work above.
    try {
      const candidates = await expansionCandidatesFromStripe(stripe, now);
      const ex = candidates.length
        ? await queueExpansionOffers(sb, candidates, { now, proAnnualCents: await proAnnualPriceCents(stripe) })
        : { queued: [], skippedUnknown: 0, errors: [] };
      report.queued.push(...ex.queued);
      report.skippedUnknown += ex.skippedUnknown;
      report.errors.push(...ex.errors);
    } catch (e) {
      report.errors.push(`expansion: ${e instanceof Error ? e.message : e}`);
    }
  }
  return report;
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 3 expansion offers. Code decides who and which offer; the writer only drafts words with placeholders.
// The money ({{savings}}) is computed from live Stripe at send time, never stored on the row.
// ─────────────────────────────────────────────────────────────────────────────

export interface ExpansionCandidate {
  email: string;
  stripeCustomer: string;
  name: string | null;
  /** When the Pro Monthly subscription started. */
  startedAt: Date;
  /** Current monthly price, cents. */
  monthlyCents: number | null;
}

export interface ExpansionReport { queued: string[]; skippedUnknown: number; errors: string[] }

/** Paying (active, not trialing, not canceling) single-seat Pro Monthly subscribers. Team plans, annual/multi-month plans, and multi-seat subs are not candidates. */
export async function expansionCandidatesFromStripe(stripe: Stripe, now: Date = new Date()): Promise<ExpansionCandidate[]> {
  const out: ExpansionCandidate[] = [];
  const seen = new Set<string>();
  for await (const sub of stripe.subscriptions.list({ status: 'active', limit: 100, expand: ['data.customer'] })) {
    if (!isMindyAppSubscription(sub)) continue;
    if (sub.cancel_at_period_end) continue;
    if (isMindyTeamSubscription(sub)) continue;
    const item = primaryItem(sub);
    const price = item && typeof item.price === 'object' ? item.price : null;
    if (!price || price.recurring?.interval !== 'month' || price.recurring?.interval_count !== 1) continue;
    if (item?.quantity !== 1) continue;
    if (isMindyTeamPriceId(price.id)) continue;
    const c = sub.customer as Stripe.Customer | Stripe.DeletedCustomer | string | null;
    if (!c || typeof c === 'string' || (c as Stripe.DeletedCustomer).deleted) continue;
    const cust = c as Stripe.Customer;
    const email = (cust.email || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const started = (sub.start_date ?? sub.created) * 1000;
    if (!Number.isFinite(started) || started > now.getTime()) continue;
    out.push({ email, stripeCustomer: cust.id, name: cust.name ?? null, startedAt: new Date(started), monthlyCents: price.unit_amount ?? null });
  }
  return out;
}

export async function queueExpansionOffers(
  sb: SupabaseClient,
  candidates: ExpansionCandidate[],
  opts: { now?: Date; proAnnualCents: number | null },
): Promise<ExpansionReport> {
  const now = opts.now ?? new Date();
  const report: ExpansionReport = { queued: [], skippedUnknown: 0, errors: [] };
  // One offer per customer per EXPANSION_REOFFER_DAYS, whatever happened to the last one (sent, rejected, closed).
  const recent = await listAllRowsSince(sb, 'expansion', new Date(now.getTime() - EXPANSION_REOFFER_DAYS * 86_400_000));
  const offered = new Set(
    recent.filter((r) => (EXPANSION_OFFER_STAGES as readonly string[]).includes(r.stage)).map((r) => (r.customer_email || '').toLowerCase()),
  );
  const day = now.toISOString().slice(0, 10);
  for (const c of candidates) {
    if (offered.has(c.email)) continue;
    try {
      const tenureDays = Math.floor((now.getTime() - c.startedAt.getTime()) / 86_400_000);
      if (tenureDays < 0) continue;
      const activeDays = await activeDaysWithin(sb, c.email, EXPANSION_ACTIVE_WINDOW_DAYS, now);
      if (activeDays === null) { report.skippedUnknown++; continue; }
      if (!expansionDue(tenureDays, activeDays)) continue;
      const domain = companyDomainOf(c.email);
      const coworkers = domain ? await coworkersActiveOnDomain(sb, c.email, domain, 30, now) : 0;
      const stage = expansionOfferFor(coworkers);
      // An annual offer must be a real saving for THIS customer (a grandfathered $49/mo plan would pay more).
      if (stage === 'annual_offer' && annualSavingsCents(c.monthlyCents, opts.proAnnualCents) === null) continue;
      const types = await recentEventTypes(sb, c.email);
      const res = await enqueue(sb, {
        workflow: 'expansion', stage, customer_email: c.email, stripe_customer: c.stripeCustomer,
        source_event_id: `expansion:${stage}:${c.email}:${day}`,
        facts: {
          stage, offer: stage === 'annual_offer' ? 'annual_plan' : 'team_plan', plan: 'Mindy Pro Monthly',
          first_name: firstNameOf(c.name), months_active: Math.floor(tenureDays / 30),
          active_days_last_7d: activeDays, teammates_same_domain: coworkers,
          top_feature_used: types ? actionLabels(types, 1)[0] ?? null : null,
        },
      });
      if (res.inserted) { report.queued.push(`${stage} ${c.email}`); offered.add(c.email); }
    } catch (e) {
      report.errors.push(`expansion ${c.email}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return report;
}

// ─────────────────────────────────────────────────────────────────────────────
// Free-to-Trial nudge trigger (expansion workflow). Run by code (a cron or the sweep caller), never an LLM.
// A free user who viewed FREE_TRIAL_NUDGE_VIEWS distinct solicitations hit a value moment → enqueue a nudge row
// so a writer can draft a trial pitch. The sender's live check (stillRelevant) closes the row the moment they
// start a trial, and the enqueue is idempotent (one open `free_to_trial_3viewed` row per customer per month).
// ─────────────────────────────────────────────────────────────────────────────

export interface FreeTrialNudgeReport {
  queued: string[];
  /** Engagement read failed for this many candidates — never nudged on a guess (unknown ≠ 0). */
  skippedUnknown: number;
  /** Candidates with no Stripe customer: the sender cannot reach them (no portal/billing link, and prepare()
   *  requires a stripe_customer), so they are not queued. A follow-up can email these via a non-Stripe path. */
  skippedNoCustomer: number;
  errors: string[];
}

export interface FreeTrialCandidate {
  email: string;
  /** The Stripe customer id, if the free user has one. Null when they have no Stripe record at all. */
  stripeCustomer: string | null;
}

/**
 * Enqueue a free-to-trial nudge for each candidate who viewed ≥ FREE_TRIAL_NUDGE_VIEWS distinct solicitations.
 * `candidates` is the caller's free-user list (e.g. Stripe customers without a Mindy subscription); sourcing it
 * here would couple this pure trigger to a large Stripe query, so it stays at the boundary.
 */
export async function queueFreeTrialNudges(
  sb: SupabaseClient,
  candidates: FreeTrialCandidate[],
  now: Date = new Date(),
): Promise<FreeTrialNudgeReport> {
  const report: FreeTrialNudgeReport = { queued: [], skippedUnknown: 0, skippedNoCustomer: 0, errors: [] };
  // One open nudge per free user per calendar month: the source_event_id and the open-stage unique constraint
  // both dedupe; a new month lets a still-free user be re-nudged after a prior row was closed/rejected.
  const monthBucket = now.toISOString().slice(0, 7);
  for (const c of candidates) {
    if (!c.email) continue;
    if (!c.stripeCustomer) { report.skippedNoCustomer++; continue; }
    try {
      const viewed = await distinctSolicitationsViewedBy(sb, c.email, { now });
      if (viewed === null) { report.skippedUnknown++; continue; }
      if (!freeTrialNudgeDue(viewed)) continue;
      const res = await enqueue(sb, {
        workflow: 'expansion',
        stage: 'free_to_trial_3viewed',
        customer_email: c.email,
        stripe_customer: c.stripeCustomer,
        source_event_id: `free_to_trial_3viewed:${c.email.toLowerCase()}:${monthBucket}`,
        facts: { stage: 'free_to_trial_3viewed', viewed_solicitations: viewed },
      });
      if (res.inserted) report.queued.push(`free_to_trial_3viewed ${c.email}`);
    } catch (e) {
      report.errors.push(`free_to_trial ${c.email}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return report;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sender (every 5 minutes, no LLM). Prints only what a human needs to see.
// ─────────────────────────────────────────────────────────────────────────────

export interface SendReport { lines: string[]; errors: string[] }

async function portalUrl(stripe: Stripe, customer: string): Promise<string> {
  const s = await stripe.billingPortal.sessions.create({ customer, return_url: APP_RETURN_URL });
  return s.url;
}

function placeholderValues(row: QueueRow, live: LiveState, portal: string | null): Record<string, string | null> {
  const f = row.facts as Record<string, unknown>;
  return {
    first_name: (f.first_name as string) || firstNameOf(live.name) || 'there',
    // Live Stripe only: when the past-due Mindy amount is unknown the placeholder stays empty and the row blocks,
    // rather than quoting a stored figure that may be stale or belong to another product.
    amount_due: formatMoney(live.amountDueCents, live.currency),
    plan: (f.plan as string) ?? null,
    savings: null, // filled live in prepare() for expansion rows only
    portal_url: portal,
    upgrade_url: (f.upgrade_url as string) ?? null,
    app_url: APP_RETURN_URL,
  };
}

/** A row the contact gate holds (72-hour cooldown, a hold, the past-due rule): not terminal, try again later. */
const DEFER = 'defer' as const;

/** Final checks for one row. Returns the filled email, or the reason it must not go out. */
async function prepare(sb: SupabaseClient, stripe: Stripe, row: QueueRow, withPortal: boolean):
  Promise<{ ok: true; to: string; subject: string; text: string; html: string } | { ok: false; status: 'blocked' | 'closed' | typeof DEFER; why: string }> {
  if (!row.customer_email || !row.stripe_customer) return { ok: false, status: 'blocked', why: 'no customer on row' };
  const parsed = parseDraft(row.draft || '');
  if (!parsed) return { ok: false, status: 'blocked', why: 'draft is not "Subject: ...", blank line, body' };
  const typed = typedValuesIn(row.draft || '');
  if (typed.length) return { ok: false, status: 'blocked', why: `draft types values instead of placeholders: ${typed.join(', ')}` };
  const live = await readLiveState(stripe, row.stripe_customer);
  if (!stillRelevant(row.workflow, row.stage, live)) return { ok: false, status: 'closed', why: 'no longer relevant (live Stripe)' };
  if (row.stage === 'inactive_14d') {
    // The customer may have come back after this row was queued. Unknown activity throws: never send on a guess.
    const last = await lastActivityAt(sb, row.customer_email);
    if (last === 'unknown') throw new Error('activity read failed; inactivity not confirmed');
    if (last && last.getTime() > new Date(row.created_at).getTime()) {
      return { ok: false, status: 'closed', why: `customer active again (${last.toISOString()})` };
    }
  }
  // The person Stripe bills now must be the person on the row, before any billing-portal link exists. A changed
  // (or missing) customer email parks the row for a human: never mail a portal link to a former address.
  if (live.email !== row.customer_email.trim().toLowerCase()) {
    return { ok: false, status: 'blocked', why: 'recipient_mismatch: the row email is not the Stripe customer\'s current email' };
  }
  if (!(await canContact(sb, row.customer_email, row.workflow, live.pastDue))) {
    return { ok: false, status: DEFER, why: 'contact gate (72-hour cooldown, hold or past-due rule); retry later' };
  }
  const needsPortal = /\{\{\s*portal_url\s*\}\}/.test(row.draft || '');
  const portal = needsPortal ? (withPortal ? await portalUrl(stripe, row.stripe_customer) : '[billing link]') : null;
  const values = placeholderValues(row, live, portal);
  // {{savings}} only ever comes from live Stripe (current monthly price × 12 − live Pro annual price), never the row.
  // Require interval === 'month', interval_count === 1, and quantity === 1 so quarterly or multi-seat plans never quote wrong savings.
  if (/\{\{\s*savings\s*\}\}/.test(row.draft || '')) {
    values.savings = row.workflow === 'expansion'
      && live.interval === 'month'
      && live.appIntervalCount === 1
      && live.appQuantity === 1
      ? formatMoney(annualSavingsCents(live.appUnitAmountCents, await proAnnualPriceCents(stripe)), 'usd')
      : null;
  }
  const subject = fillPlaceholders(parsed.subject, values);
  const body = fillPlaceholders(parsed.body, values);
  const missing = [...subject.missing, ...body.missing];
  if (missing.length) return { ok: false, status: 'blocked', why: `no value for {{${missing.join('}}, {{')}}}` };
  return { ok: true, to: row.customer_email, subject: subject.text, text: body.text, html: bodyToHtml(body.text) };
}

/** Thrown when the email provider call itself failed: the email may or may not have gone out. */
class SendOutcomeUnknown extends Error {}

type ClaimedResult =
  | { sent: true; to: string; subject: string }
  | { sent: false; status: Status; why: string; retry: boolean };

/**
 * Final checks + delivery for a row this run has ALREADY claimed (moved to 'sending' with a compare-and-set).
 * Only the claimer gets here, so two overlapping runs can never email the same row. `releaseTo` is where the row
 * goes back to when nothing was sent and it may be retried.
 */
async function sendClaimed(sb: SupabaseClient, stripe: Stripe, row: QueueRow, releaseTo: Status): Promise<ClaimedResult> {
  const release = async (why: string): Promise<ClaimedResult> => {
    await setStatusFrom(sb, row.id, 'sending', releaseTo, why);
    return { sent: false, status: releaseTo, why, retry: true };
  };
  let prep: Awaited<ReturnType<typeof prepare>>;
  try {
    // One email per customer at a time: two runs sending two different rows (day 3 and day 7) to the same person
    // could both pass the 72-hour gate before either logs. If another of their rows is mid-send, wait a run.
    if (row.customer_email && (await otherRowSending(sb, row.customer_email, row.id))) {
      return await release('another email to this customer is being sent; retry next run');
    }
    prep = await prepare(sb, stripe, row, true);
  } catch (e) {
    await setStatusFrom(sb, row.id, 'sending', releaseTo, `final checks failed: ${e instanceof Error ? e.message : e}`);
    throw e;
  }
  if (!prep.ok) {
    if (prep.status === DEFER) return release(prep.why);
    await setStatusFrom(sb, row.id, 'sending', prep.status, prep.why);
    return { sent: false, status: prep.status, why: prep.why, retry: false };
  }
  let blockReason: string | null = null;
  let sent: boolean;
  try {
    sent = await sendEmail({
      to: prep.to,
      subject: prep.subject,
      html: prep.html,
      text: prep.text,
      emailType: `growth_${row.workflow}`,
      eventSource: 'growth-agents',
      transactional: row.workflow === 'recovery' && row.stage.startsWith('dunning_'), // billing notices
      metadata: { queue_id: row.id, stage: row.stage },
      strictOutcome: true, // split "maybe sent" (EmailOutcomeUnknownError) from a definite rejection
      onBlocked: (reason) => { blockReason = reason; },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof ResendSendError || e instanceof UnapprovedSenderError) {
      // Definitely not sent (explicit provider rejection, or refused before the provider): free it for a retry.
      await setStatusFrom(sb, row.id, 'sending', releaseTo, `not sent: ${msg}`);
      throw new Error(`#${row.id} not sent: ${msg}`);
    }
    // Anything else may have gone out. Leave the row in 'sending' for a human; retrying could email twice.
    throw new SendOutcomeUnknown(`#${row.id} send outcome unknown (${msg}); left in "sending", check the email log before touching it`);
  }
  if (!sent) {
    const reason: string = blockReason ?? 'blocked (no reason given)';
    if (blockIsFinal(reason)) {
      // A suppressed or undeliverable address will never pass: park it, never retry, never trip the breaker.
      await setStatusFrom(sb, row.id, 'sending', 'suppressed', `email guard: ${reason}`);
      return { sent: false, status: 'suppressed', why: `email guard: ${reason}`, retry: false };
    }
    return release(`email guard: ${reason}; retry next run`);
  }
  // Log BEFORE leaving 'sending': until the log row exists, otherRowSending keeps this customer's other rows waiting.
  try {
    await logOutreach(sb, row);
  } finally {
    await setStatusFrom(sb, row.id, 'sending', 'sent');
  }
  return { sent: true, to: prep.to, subject: prep.subject };
}

const STUCK_SENDING_MS = 10 * 60_000;

async function recordFailure(sb: SupabaseClient, workflow: Workflow, report: SendReport, why: string): Promise<void> {
  const state = await readState(sb, workflow);
  const failures = (state?.consecutive_failures ?? 0) + 1;
  if (failures >= BREAKER_FAILURES) {
    await bumpState(sb, workflow, { consecutive_failures: failures, mode: 'paused' });
    report.lines.push(`⛔ ${workflow} PAUSED after ${failures} failures in a row. Last: ${why}. A human must fix it and set the mode again.`);
  } else {
    await bumpState(sb, workflow, { consecutive_failures: failures });
  }
}

/** Claim a row (from → sending) and send it. Reports the outcome; errors count toward the breaker. */
async function claimAndSend(sb: SupabaseClient, stripe: Stripe, row: QueueRow, from: Status, report: SendReport): Promise<void> {
  try {
    // Claim first. A run that loses the claim skips the row: another run is sending it.
    if (!(await setStatusFrom(sb, row.id, from, 'sending'))) return;
    const res = await sendClaimed(sb, stripe, row, from);
    if (res.sent) {
      await bumpState(sb, row.workflow, { consecutive_failures: 0 });
      report.lines.push(`📧 SENT #${row.id} ${row.stage} → ${res.to}: "${res.subject}"`);
    } else if (res.status === 'blocked') {
      report.lines.push(`⚠️ #${row.id} ${row.workflow}/${row.stage} blocked: ${res.why}`);
    } else if (res.status === 'suppressed') {
      report.lines.push(`🚫 #${row.id} ${row.workflow}/${row.stage} not sent, parked: ${res.why}`);
    } else if (res.retry) {
      report.lines.push(`⏸ #${row.id} ${row.workflow}/${row.stage} not sent yet: ${res.why}`);
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    report.errors.push(`#${row.id}: ${why}`);
    await recordFailure(sb, row.workflow, report, why).catch(() => {});
  }
}

export async function sendReady(sb: SupabaseClient, stripe: Stripe, sendSwitch = process.env.GROWTH_AGENT_SEND): Promise<SendReport> {
  const report: SendReport = { lines: [], errors: [] };
  // Every row of each status, read in keyset pages: a fixed cap starved the newer rows behind older ones.
  const stuck = await listAllWithStatus(sb, 'sending');
  for (const r of stuck.filter((x) => Date.now() - new Date(x.updated_at).getTime() > STUCK_SENDING_MS)) {
    report.lines.push(`⚠️ #${r.id} ${r.workflow}/${r.stage} stuck in "sending" since ${r.updated_at}: check the email log, then set it by hand`);
  }
  const rows = await listAllWithStatus(sb, 'ready');
  for (const row of rows.filter((r) => r.workflow !== 'content')) {
    try {
      const state = await readState(sb, row.workflow);
      const decision = decideSend(state?.mode ?? 'shadow', sendSwitch);
      if (decision === 'skip') continue;
      if (decision === 'send') {
        await claimAndSend(sb, stripe, row, 'ready', report);
        continue;
      }
      const prep = await prepare(sb, stripe, row, false);
      if (!prep.ok) {
        if (prep.status === DEFER) {
          report.lines.push(`⏸ #${row.id} ${row.workflow}/${row.stage} waiting: ${prep.why}`);
          continue;
        }
        await setStatusFrom(sb, row.id, 'ready', prep.status, prep.why);
        if (prep.status === 'blocked') report.lines.push(`⚠️ #${row.id} ${row.workflow}/${row.stage} blocked: ${prep.why}`);
        continue;
      }
      if (decision === 'log') {
        await setStatusFrom(sb, row.id, 'ready', 'shadow_logged');
        report.lines.push(`👀 SHADOW #${row.id} ${row.stage} → ${prep.to}: "${prep.subject}"`);
      } else {
        await setStatusFrom(sb, row.id, 'ready', 'awaiting_approval');
        report.lines.push(`✋ APPROVAL NEEDED #${row.id} ${row.stage} → ${prep.to}\nSubject: ${prep.subject}\n\n${prep.text}\n\nApprove: a signed-in admin sends {action:'approve', id:${row.id}} (the agent key cannot approve). Reject: REJECT ${row.id} <reason>`);
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      report.errors.push(`#${row.id}: ${why}`);
      await recordFailure(sb, row.workflow, report, why).catch(() => {});
    }
  }

  // Rows a human approved while sending was switched off. They go out once the switch is on (final checks run
  // again at send time), and only while their workflow is in copilot or autonomous: shadow or paused holds them.
  const approved = (await listAllWithStatus(sb, 'approved')).filter((r) => r.workflow !== 'content');
  if (approved.length && sendSwitch !== 'on') {
    report.lines.push(`✅ ${approved.length} approved email(s) waiting: they send once GROWTH_AGENT_SEND is on`);
  } else {
    for (const row of approved) {
      try {
        const mode = (await readState(sb, row.workflow))?.mode;
        if (mode !== 'copilot' && mode !== 'autonomous') continue;
      } catch (e) {
        report.errors.push(`#${row.id}: ${e instanceof Error ? e.message : e}`);
        continue;
      }
      await claimAndSend(sb, stripe, row, 'approved', report);
    }
  }
  return report;
}

/**
 * Co-Pilot decision by a human. Approve sends now only when the send switch is on AND the workflow is in copilot or
 * autonomous; otherwise the approval is recorded and the row waits (the sender holds approved rows the same way).
 * `approver` is the signed-in admin who approved (the route refuses an approval made with the agent key).
 */
export async function decide(
  sb: SupabaseClient, stripe: Stripe, id: number, approve: boolean, reason: string, sendSwitch = process.env.GROWTH_AGENT_SEND,
  approver = 'unknown'
): Promise<{ ok: boolean; message: string }> {
  const row = await getRow(sb, id);
  if (!row || row.status !== 'awaiting_approval') return { ok: false, message: `#${id} is not awaiting approval` };
  const changed = { ok: false, message: `#${id} changed while deciding (another decision got there first); re-read it` };
  // Counters move only when this decision actually moved the row.
  const count = async (field: 'approvals' | 'rejections') => {
    const state = await readState(sb, row.workflow);
    await bumpState(sb, row.workflow, { [field]: (state?.[field] ?? 0) + 1 });
  };
  if (!approve) {
    if (!(await setStatusFrom(sb, id, 'awaiting_approval', 'rejected', reason || 'rejected'))) return changed;
    await count('rejections');
    return { ok: true, message: `#${id} rejected` };
  }
  if (sendSwitch !== 'on') {
    if (!(await setStatusFrom(sb, id, 'awaiting_approval', 'approved', `approved by ${approver}; waiting for GROWTH_AGENT_SEND`))) return changed;
    await count('approvals');
    return { ok: true, message: `#${id} approved. It sends on the first sender run after GROWTH_AGENT_SEND is turned on (final checks run again then).` };
  }
  // Paused (breaker or human) or shadow: record the approval, never send now.
  const mode = (await readState(sb, row.workflow))?.mode ?? 'unknown';
  if (mode !== 'copilot' && mode !== 'autonomous') {
    if (!(await setStatusFrom(sb, id, 'awaiting_approval', 'approved', `approved by ${approver}; held while ${row.workflow} is ${mode}`))) return changed;
    await count('approvals');
    return { ok: true, message: `#${id} approved but NOT sent: ${row.workflow} is in ${mode}. It sends once a human sets copilot or autonomous.` };
  }
  if (!(await setStatusFrom(sb, id, 'awaiting_approval', 'sending'))) return changed;
  await count('approvals');
  try {
    // Nothing sent → back to awaiting_approval, so the human can approve again.
    const res = await sendClaimed(sb, stripe, row, 'awaiting_approval');
    if (res.sent) return { ok: true, message: `#${id} sent to ${res.to}` };
    if (res.retry) return { ok: false, message: `#${id} not sent: ${res.why}. Still awaiting approval; approve again to retry.` };
    return { ok: false, message: `#${id} not sent: ${res.why}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
