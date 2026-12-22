/**
 * Monday CEO scorecard — the $0 collector. Computes what Stripe and the queue can prove; every lever it cannot
 * measure yet is reported as null with a reason ("unknown is never zero").
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMindyAppSubscription, isTeamSubscription } from '@/lib/billing/app-subscription-end';
import { collectFunnel } from './funnel';
import { collectOutcomes, type OutcomeReport } from './outcomes';

export interface Lever { value: number | null; unit: string; target: string; phase: number; source: string; note?: string }

/** Pure: a subscription's monthly value in cents (annual / 12). */
export function monthlyCents(sub: Pick<Stripe.Subscription, 'items'> & { discounts?: unknown }): number {
  let total = 0;
  for (const item of sub.items.data) {
    const p = item.price;
    if (!p?.unit_amount || !p.recurring) continue;
    const qty = item.quantity ?? 1;
    const perInterval = p.unit_amount * qty;
    const months = p.recurring.interval === 'year' ? 12 * (p.recurring.interval_count || 1)
      : p.recurring.interval === 'month' ? (p.recurring.interval_count || 1)
      : p.recurring.interval === 'week' ? (p.recurring.interval_count || 1) * 12 / 52
      : (p.recurring.interval_count || 1) / 30;
    total += perInterval / months;
  }
  // Percent coupons (list read with expand: ['data.discounts']). Unexpanded ids are ignored.
  for (const d of Array.isArray(sub.discounts) ? sub.discounts : []) {
    const disc = d as { coupon?: { percent_off?: number | null }; source?: { coupon?: { percent_off?: number | null } | string } };
    const coupon = disc?.coupon ?? (typeof disc?.source?.coupon === 'object' ? disc.source.coupon : undefined);
    const pct = coupon?.percent_off;
    if (pct) total = total * (1 - pct / 100);
  }
  return Math.round(total);
}

const QPAGE = 1000;
const QMAX_PAGES = 100;

/** Every queue row of the window, paged (one unpaged read stops at PostgREST's row cap and undercounts silently).
 *  A failed or over-long read returns an error: the caller reports the counts as unknown, never as 0. */
async function queueRowsSince(sb: SupabaseClient, since: Date): Promise<{ rows: { workflow: string; status: string }[]; error: { message: string } | null }> {
  const rows: { workflow: string; status: string }[] = [];
  for (let page = 0; page < QMAX_PAGES; page++) {
    const { data, error } = await sb.from('growth_agent_queue').select('id, workflow, status')
      .gte('created_at', since.toISOString()).order('id', { ascending: true }).range(page * QPAGE, page * QPAGE + QPAGE - 1);
    if (error) return { rows, error };
    rows.push(...((data || []) as { workflow: string; status: string }[]));
    if ((data || []).length < QPAGE) return { rows, error: null };
  }
  return { rows, error: { message: `more than ${QPAGE * QMAX_PAGES} rows; counts incomplete` } };
}

export async function collectScorecard(stripe: Stripe, sb: SupabaseClient, now: Date = new Date()) {
  const since30 = Math.floor(now.getTime() / 1000) - 30 * 86_400;
  let mrrCents = 0, paying = 0, pastDue = 0, annual = 0, team = 0;
  for (const status of ['active', 'past_due'] as const) {
    for await (const sub of stripe.subscriptions.list({ status, limit: 100, expand: ['data.discounts'] })) {
      if (!isMindyAppSubscription(sub)) continue;
      paying++;
      if (status === 'past_due') pastDue++;
      mrrCents += monthlyCents(sub);
      if (sub.items.data.some((i) => i.price?.recurring?.interval === 'year')) annual++;
      if (isTeamSubscription(sub)) team++;
    }
  }
  // Cancellations by the date they ENDED, not the date the subscription was created: a long-tenured customer who
  // cancelled this month is churn too. The subscription list can only filter by creation date, so read the
  // subscription-ended events of the window (Stripe keeps 30 days of events, which is this window).
  let canceled30 = 0, canceledFailedPayment30 = 0;
  const seenEnded = new Set<string>();
  for await (const ev of stripe.events.list({ type: 'customer.subscription.deleted', created: { gte: since30 }, limit: 100 })) {
    const sub = ev.data.object as Stripe.Subscription;
    if (seenEnded.has(sub.id) || !isMindyAppSubscription(sub)) continue;
    seenEnded.add(sub.id);
    canceled30++;
    if (sub.cancellation_details?.reason === 'payment_failed') canceledFailedPayment30++;
  }
  const startBase = paying + canceled30;
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

  const { rows: qrows, error: qerr } = await queueRowsSince(sb, new Date(now.getTime() - 7 * 86_400_000));
  const { data: states, error: serr } = await sb.from('growth_agent_workflow_state').select('*');
  if (serr) console.error('[growth-agents] workflow state read failed:', serr.message);
  if (qerr) console.error('[growth-agents] queue stats read failed:', qerr.message);
  const workflows: Record<string, Record<string, number>> = {};
  for (const r of qrows) {
    workflows[r.workflow] ??= {};
    workflows[r.workflow][r.status] = (workflows[r.workflow][r.status] ?? 0) + 1;
  }

  const missing = (phase: number, target: string, unit: string, note: string): Lever =>
    ({ value: null, unit, target, phase, source: 'not measured yet', note });

  // GA4 funnel levers 5–10 — collected independently; a failure leaves them null-with-reason.
  let funnel: Record<string, Lever> = {};
  try {
    funnel = await collectFunnel(stripe, sb, now);
  } catch (e) {
    console.error('[growth-agents] funnel collect failed:', e instanceof Error ? e.message : e);
  }
  const funnelLever = (id: string, fallback: Lever): Lever => funnel[id] ?? fallback;

  // Did each email do its job? Sent vs shadow (no-email baseline). A failure reports null with the reason.
  let outcomes: OutcomeReport | null = null;
  let outcomesError: string | null = null;
  try {
    outcomes = await collectOutcomes(stripe, sb, now);
  } catch (e) {
    outcomesError = e instanceof Error ? e.message : String(e);
    console.error('[growth-agents] outcomes collect failed:', outcomesError);
  }

  const levers: Record<string, Lever> = {
    '1_monthly_paid_churn': { value: pct(canceled30, startBase), unit: '%', target: '≤ 4%', phase: 1, source: 'Stripe: Mindy app subs ended in last 30d / (live + ended)' },
    '2_failed_payment_share': { value: pct(pastDue, paying), unit: '% of paying past due', target: '< 2%', phase: 1, source: 'Stripe live subscriptions', note: `${canceledFailedPayment30} cancellations in 30d were payment_failed` },
    '3_arpu': { value: paying ? Math.round(mrrCents / paying) / 100 : null, unit: '$', target: '$250', phase: 3, source: 'Stripe MRR / paying', note: `annual ${pct(annual, paying)}%, team ${pct(team, paying)}%` },
    '4_new_paying_per_month': missing(4, '~370/mo', 'customers', 'needs first-payment events by month'),
    '5_trial_to_paid': funnelLever('5_trial_to_paid', missing(2, '≥ 60%', '%', 'funnel unavailable')),
    '6_pricing_to_trial': funnelLever('6_pricing_to_trial', missing(2, '10%, 80% checkout', '%', 'funnel unavailable')),
    '7_home_to_pricing': funnelLever('7_home_to_pricing', missing(2, '12%, 60s+', '%', 'funnel unavailable')),
    '8_monthly_visits': funnelLever('8_monthly_visits', missing(4, '~50,000', 'visits', 'funnel unavailable')),
    '9_free_to_trial': funnelLever('9_free_to_trial', missing(2, '20%+', '%', 'funnel unavailable')),
    '10_lead_magnet_to_trial': funnelLever('10_lead_magnet_to_trial', missing(2, '10%+', '%', 'funnel unavailable')),
  };

  return {
    as_of: now.toISOString(),
    mrr: mrrCents / 100,
    paying_customers: paying,
    past_due: pastDue,
    canceled_last_30d: canceled30,
    levers,
    workflows_last_7d: qerr ? null : workflows,
    workflow_state: serr ? null : states,
    outcomes,
    ...(outcomesError ? { outcomes_error: outcomesError } : {}),
  };
}
