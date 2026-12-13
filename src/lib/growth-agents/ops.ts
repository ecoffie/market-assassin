/**
 * Growth agent operations run by code (never by an LLM): the sweep (follow-up triggers + closing stale rows),
 * the sender (final checks + the actual email) and the approval step.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmail } from '@/lib/send-email';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';
import {
  BREAKER_FAILURES, bodyToHtml, decideSend, dunningStageDue, fillPlaceholders, parseDraft, typedValuesIn,
  actionLabels, firstNameOf, formatMoney, type Status, type Workflow,
} from './core';
import { readLiveState, stillRelevant, type LiveState } from './live-state';
import {
  bumpState, canContact, enqueue, lastActivityAt, listAllRowsSince, listRows, logOutreach, readState, recentEventTypes, setStatusFrom,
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
        facts: { ...r.facts, stage: due, amount_due: formatMoney(live.amountDueCents, live.currency) ?? r.facts.amount_due },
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
    amount_due: formatMoney(live.amountDueCents, live.currency) ?? (f.amount_due as string) ?? null,
    plan: (f.plan as string) ?? null,
    savings: (f.savings as string) ?? null,
    portal_url: portal,
    upgrade_url: (f.upgrade_url as string) ?? null,
    app_url: APP_RETURN_URL,
  };
}

/** Final checks for one row. Returns the filled email, or the reason it must not go out. */
async function prepare(sb: SupabaseClient, stripe: Stripe, row: QueueRow, withPortal: boolean):
  Promise<{ ok: true; to: string; subject: string; text: string; html: string } | { ok: false; status: 'suppressed' | 'blocked' | 'closed'; why: string }> {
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
  if (!(await canContact(sb, row.customer_email, row.workflow, live.pastDue))) return { ok: false, status: 'suppressed', why: 'suppression gate' };
  const needsPortal = /\{\{\s*portal_url\s*\}\}/.test(row.draft || '');
  const portal = needsPortal ? (withPortal ? await portalUrl(stripe, row.stripe_customer) : '[billing link]') : null;
  const values = placeholderValues(row, live, portal);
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
  | { sent: false; status: Status; why: string };

/**
 * Final checks + delivery for a row this run has ALREADY claimed (moved to 'sending' with a compare-and-set).
 * Only the claimer gets here, so two overlapping runs can never email the same row. `releaseTo` is where the row
 * goes back to when nothing was sent and it may be retried.
 */
async function sendClaimed(sb: SupabaseClient, stripe: Stripe, row: QueueRow, releaseTo: Status): Promise<ClaimedResult> {
  let prep: Awaited<ReturnType<typeof prepare>>;
  try {
    prep = await prepare(sb, stripe, row, true);
  } catch (e) {
    await setStatusFrom(sb, row.id, 'sending', releaseTo, `final checks failed: ${e instanceof Error ? e.message : e}`);
    throw e;
  }
  if (!prep.ok) {
    await setStatusFrom(sb, row.id, 'sending', prep.status, prep.why);
    return { sent: false, status: prep.status, why: prep.why };
  }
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
    });
  } catch (e) {
    // Leave the row in 'sending' for a human. Retrying could email the customer twice.
    throw new SendOutcomeUnknown(`#${row.id} send outcome unknown (${e instanceof Error ? e.message : e}); left in "sending", check the email log before touching it`);
  }
  if (!sent) {
    await setStatusFrom(sb, row.id, 'sending', releaseTo, 'send refused by email guard');
    return { sent: false, status: releaseTo, why: 'send refused by email guard' };
  }
  await setStatusFrom(sb, row.id, 'sending', 'sent');
  await logOutreach(sb, row);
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

export async function sendReady(sb: SupabaseClient, stripe: Stripe, sendSwitch = process.env.GROWTH_AGENT_SEND): Promise<SendReport> {
  const report: SendReport = { lines: [], errors: [] };
  const stuck = await listRows(sb, null, 'sending', 20);
  for (const r of stuck.filter((x) => Date.now() - new Date(x.updated_at).getTime() > STUCK_SENDING_MS)) {
    report.lines.push(`⚠️ #${r.id} ${r.workflow}/${r.stage} stuck in "sending" since ${r.updated_at}: check the email log, then set it by hand`);
  }
  const rows = await listRows(sb, null, 'ready', 20);
  for (const row of rows.filter((r) => r.workflow !== 'content')) {
    let claimed = false;
    try {
      const state = await readState(sb, row.workflow);
      const decision = decideSend(state?.mode ?? 'shadow', sendSwitch);
      if (decision === 'skip') continue;
      if (decision === 'send') {
        // Claim first. A run that loses the claim skips the row: another run is sending it.
        claimed = await setStatusFrom(sb, row.id, 'ready', 'sending');
        if (!claimed) continue;
        const res = await sendClaimed(sb, stripe, row, 'ready');
        if (res.sent) {
          await bumpState(sb, row.workflow, { consecutive_failures: 0 });
        } else if (res.status === 'blocked') {
          report.lines.push(`⚠️ #${row.id} ${row.workflow}/${row.stage} blocked: ${res.why}`);
        } else if (res.status === 'ready') {
          await recordFailure(sb, row.workflow, report, `sendEmail refused #${row.id}`);
        }
        continue;
      }
      const prep = await prepare(sb, stripe, row, false);
      if (!prep.ok) {
        await setStatusFrom(sb, row.id, 'ready', prep.status, prep.why);
        if (prep.status === 'blocked') report.lines.push(`⚠️ #${row.id} ${row.workflow}/${row.stage} blocked: ${prep.why}`);
        continue;
      }
      if (decision === 'log') {
        await setStatusFrom(sb, row.id, 'ready', 'shadow_logged');
        report.lines.push(`👀 SHADOW #${row.id} ${row.stage} → ${prep.to}: "${prep.subject}"`);
      } else {
        await setStatusFrom(sb, row.id, 'ready', 'awaiting_approval');
        report.lines.push(`✋ APPROVAL NEEDED #${row.id} ${row.stage} → ${prep.to}\nSubject: ${prep.subject}\n\n${prep.text}\n\nReply: APPROVE ${row.id}  or  REJECT ${row.id} <reason>`);
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      report.errors.push(`#${row.id}: ${why}`);
      await recordFailure(sb, row.workflow, report, why).catch(() => {});
    }
  }
  return report;
}

/** Co-Pilot decision by a human (via Hermes chat). Approve sends now if the send switch is on. */
export async function decide(
  sb: SupabaseClient, stripe: Stripe, id: number, approve: boolean, reason: string, sendSwitch = process.env.GROWTH_AGENT_SEND
): Promise<{ ok: boolean; message: string }> {
  const rows = await listRows(sb, null, 'awaiting_approval', 100);
  const row = rows.find((r) => r.id === id);
  if (!row) return { ok: false, message: `#${id} is not awaiting approval` };
  const state = await readState(sb, row.workflow);
  if (!approve) {
    await setStatusFrom(sb, id, 'awaiting_approval', 'rejected', reason || 'rejected');
    await bumpState(sb, row.workflow, { rejections: (state?.rejections ?? 0) + 1 });
    return { ok: true, message: `#${id} rejected` };
  }
  await bumpState(sb, row.workflow, { approvals: (state?.approvals ?? 0) + 1 });
  if (sendSwitch !== 'on') {
    await setStatusFrom(sb, id, 'awaiting_approval', 'approved', 'approved; sending is switched off (GROWTH_AGENT_SEND)');
    return { ok: true, message: `#${id} approved and counted. Not sent: sending is switched off until Eric turns on GROWTH_AGENT_SEND.` };
  }
  if (!(await setStatusFrom(sb, id, 'awaiting_approval', 'sending'))) {
    return { ok: false, message: `#${id} changed while approving (another approval is sending it); re-read it` };
  }
  try {
    // Nothing sent → back to awaiting_approval, so the human can approve again ('approved' has no retry path).
    const res = await sendClaimed(sb, stripe, row, 'awaiting_approval');
    if (res.sent) return { ok: true, message: `#${id} sent to ${res.to}` };
    if (res.status === 'awaiting_approval') return { ok: false, message: `#${id} not sent: the email guard refused it; still awaiting approval, approve again to retry` };
    return { ok: false, message: `#${id} not sent: ${res.why}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
