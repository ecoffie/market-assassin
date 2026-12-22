/**
 * Outcome feedback for the Monday scorecard: did each growth email do its job?
 *
 * Every touch has a goal and a window. After the window closes, the result is read from Stripe, the source of
 * truth for money, and compared with the rows the workflow held in SHADOW. A shadow row went through the same
 * checks but was never sent, so the shadow group is the control: "what happens with no email". The difference
 * between the two rates is what the email added.
 *
 *   recovery   goal: a Mindy app invoice is paid within 7 days of the touch
 *   expansion  goal: a paid Mindy invoice on an annual or Team subscription within 14 days of the touch
 *
 * Reads only. No migration: the touch time is the queue row's updated_at, which is set when the row moves to
 * `sent` or `shadow_logged` and not changed after (both are final statuses).
 *
 * "Unknown is never zero": a window still open is `pending`, a Stripe read that fails is `unknown`, and neither
 * counts in a rate. A rate with no decided touches is null.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';
import { listCustomerSubscriptions } from '@/lib/stripe/resolve-customer';
import { invoiceSubscriptionId, isMindyTeamSubscription } from './live-state';

const DAY_MS = 86_400_000;

export const OUTCOME_GOALS = {
  recovery: { days: 7, goal: 'Mindy app invoice paid within 7 days of the email' },
  expansion: { days: 14, goal: 'paid Mindy invoice on an annual or Team plan within 14 days of the email' },
} as const;
export type OutcomeWorkflow = keyof typeof OUTCOME_GOALS;
export const isOutcomeWorkflow = (w: string): w is OutcomeWorkflow => w in OUTCOME_GOALS;

export type Outcome = 'won' | 'lost' | 'pending' | 'unknown';

/** A paid Mindy app invoice, reduced to what the outcome rules need. */
export interface PaidMindyInvoice {
  paidAtMs: number;
  amountPaidCents: number;
  /** The invoice's subscription is annual or a Team plan. */
  upgradePlan: boolean;
}

/** Pure: one touch's outcome from the customer's paid Mindy invoices. */
export function touchOutcome(workflow: OutcomeWorkflow, touchAt: Date, now: Date, paid: PaidMindyInvoice[] | null): Outcome {
  const start = touchAt.getTime();
  const end = start + OUTCOME_GOALS[workflow].days * DAY_MS;
  const inWindow = (paid ?? []).filter((p) => p.paidAtMs >= start && p.paidAtMs < end && p.amountPaidCents > 0);
  const hit = workflow === 'recovery' ? inWindow.length > 0 : inWindow.some((p) => p.upgradePlan);
  // A goal already met is final even while the window is open; a miss is only final once the window has closed.
  if (paid !== null && hit) return 'won';
  if (now.getTime() < end) return 'pending';
  if (paid === null) return 'unknown';
  return 'lost';
}

export interface OutcomeTally { won: number; lost: number; pending: number; unknown: number; rate: number | null }
const emptyTally = (): OutcomeTally => ({ won: 0, lost: 0, pending: 0, unknown: 0, rate: null });

/** Pure: won / (won + lost) as a percentage with one decimal; null when nothing is decided yet. */
export function outcomeRate(t: Pick<OutcomeTally, 'won' | 'lost'>): number | null {
  const d = t.won + t.lost;
  return d > 0 ? Math.round((t.won / d) * 1000) / 10 : null;
}

export interface StageOutcomes {
  goal: string;
  window_days: number;
  /** Emails that went out. */
  sent: OutcomeTally;
  /** Same checks, never sent: the no-email baseline. */
  shadow: OutcomeTally;
  /** sent.rate minus shadow.rate, in percentage points; null when either side has no decided touches. */
  lift_points: number | null;
}

export interface Touch { workflow: OutcomeWorkflow; stage: string; stripe_customer: string | null; status: 'sent' | 'shadow_logged'; updated_at: string }

/** Pure: tally touches by workflow and stage. `paidByCustomer` holds null for a customer whose read failed. */
export function tallyOutcomes(touches: Touch[], paidByCustomer: Map<string, PaidMindyInvoice[] | null>, now: Date): Record<string, StageOutcomes> {
  const out: Record<string, StageOutcomes> = {};
  for (const t of touches) {
    const key = `${t.workflow}/${t.stage}`;
    out[key] ??= { goal: OUTCOME_GOALS[t.workflow].goal, window_days: OUTCOME_GOALS[t.workflow].days, sent: emptyTally(), shadow: emptyTally(), lift_points: null };
    const paid = t.stripe_customer ? paidByCustomer.get(t.stripe_customer) ?? null : null;
    const o = touchOutcome(t.workflow, new Date(t.updated_at), now, paid);
    out[key][t.status === 'sent' ? 'sent' : 'shadow'][o]++;
  }
  for (const s of Object.values(out)) {
    s.sent.rate = outcomeRate(s.sent);
    s.shadow.rate = outcomeRate(s.shadow);
    s.lift_points = s.sent.rate !== null && s.shadow.rate !== null ? Math.round((s.sent.rate - s.shadow.rate) * 10) / 10 : null;
  }
  return out;
}

const INVOICE_PAGES = 10;

/** Every paid Mindy app invoice of a customer created since `sinceSec`. Throws on a partial read. */
export async function paidMindyInvoices(stripe: Stripe, customerId: string, sinceSec: number): Promise<PaidMindyInvoice[]> {
  const subs = await listCustomerSubscriptions(stripe, customerId);
  const mindy = new Map<string, boolean>();
  for (const s of subs) {
    if (!isMindyAppSubscription(s)) continue;
    const annual = s.items.data.some((i) => i.price?.recurring?.interval === 'year');
    mindy.set(s.id, annual || isMindyTeamSubscription(s));
  }
  const out: PaidMindyInvoice[] = [];
  if (mindy.size === 0) return out;
  let startingAfter: string | undefined;
  for (let page = 0; page < INVOICE_PAGES; page++) {
    const res = await stripe.invoices.list({
      customer: customerId, status: 'paid', created: { gte: sinceSec }, limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    const batch = res.data ?? [];
    for (const inv of batch) {
      const subId = invoiceSubscriptionId(inv);
      const paidAt = inv.status_transitions?.paid_at;
      if (!subId || !mindy.has(subId) || !paidAt) continue;
      out.push({ paidAtMs: paidAt * 1000, amountPaidCents: inv.amount_paid, upgradePlan: mindy.get(subId) === true });
    }
    if (!res.has_more || batch.length === 0) return out;
    startingAfter = batch[batch.length - 1].id;
  }
  throw new Error(`paid invoice list for ${customerId} exceeded ${INVOICE_PAGES} pages`);
}

/** Touches older than this are not re-read: every window has long closed. */
export const OUTCOME_LOOKBACK_DAYS = 45;
/** An invoice paid after the touch can have been created up to this long before it (dunning retries). */
const INVOICE_CREATED_SLACK_DAYS = 45;
const TOUCH_PAGE = 500;
const TOUCH_MAX_PAGES = 4;
/** At most this many customers are read from Stripe per scorecard: a bigger batch reports itself incomplete. */
export const MAX_OUTCOME_CUSTOMERS = 250;

export interface OutcomeReport {
  window: string;
  by_stage: Record<string, StageOutcomes>;
  /** Set when some touches could not be read: their outcomes are `unknown`, never `lost`. */
  incomplete: string | null;
}

/** Outcomes of every recovery and expansion touch of the last OUTCOME_LOOKBACK_DAYS. Throws if the queue cannot be read. */
export async function collectOutcomes(stripe: Stripe, sb: SupabaseClient, now: Date = new Date()): Promise<OutcomeReport> {
  const since = new Date(now.getTime() - OUTCOME_LOOKBACK_DAYS * DAY_MS);
  const touches: Touch[] = [];
  let incomplete: string | null = null;
  for (let page = 0; ; page++) {
    if (page === TOUCH_MAX_PAGES) { incomplete = `more than ${TOUCH_PAGE * TOUCH_MAX_PAGES} touches; oldest read only`; break; }
    const { data, error } = await sb.from('growth_agent_queue')
      .select('id, workflow, stage, stripe_customer, status, updated_at')
      .in('workflow', Object.keys(OUTCOME_GOALS))
      .in('status', ['sent', 'shadow_logged'])
      .gte('updated_at', since.toISOString())
      .order('id', { ascending: true })
      .range(page * TOUCH_PAGE, page * TOUCH_PAGE + TOUCH_PAGE - 1);
    if (error) throw new Error(`outcome queue read failed: ${error.message}`);
    const rows = (data || []) as (Touch & { id: number })[];
    touches.push(...rows.filter((r) => isOutcomeWorkflow(r.workflow)));
    if (rows.length < TOUCH_PAGE) break;
  }

  // One Stripe read per customer, from just before their earliest touch.
  const earliest = new Map<string, number>();
  for (const t of touches) {
    if (!t.stripe_customer) continue;
    const at = Date.parse(t.updated_at);
    earliest.set(t.stripe_customer, Math.min(earliest.get(t.stripe_customer) ?? at, at));
  }
  const paidByCustomer = new Map<string, PaidMindyInvoice[] | null>();
  let read = 0;
  let failed = 0;
  for (const [customer, at] of earliest) {
    if (read >= MAX_OUTCOME_CUSTOMERS) { paidByCustomer.set(customer, null); continue; }
    read++;
    try {
      paidByCustomer.set(customer, await paidMindyInvoices(stripe, customer, Math.floor(at / 1000) - INVOICE_CREATED_SLACK_DAYS * 86_400));
    } catch (e) {
      failed++;
      paidByCustomer.set(customer, null);
      console.error('[growth-agents] outcome read failed:', customer, e instanceof Error ? e.message : e);
    }
  }
  const notes = [
    incomplete,
    earliest.size > MAX_OUTCOME_CUSTOMERS ? `${earliest.size - MAX_OUTCOME_CUSTOMERS} customers over the ${MAX_OUTCOME_CUSTOMERS}-customer read cap` : null,
    failed ? `${failed} customer read(s) failed` : null,
  ].filter(Boolean);

  return {
    window: `touches of the last ${OUTCOME_LOOKBACK_DAYS} days; sent vs shadow (no-email baseline)`,
    by_stage: tallyOutcomes(touches, paidByCustomer, now),
    incomplete: notes.length ? notes.join('; ') : null,
  };
}
