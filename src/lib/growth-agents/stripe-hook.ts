/**
 * Stripe webhook → growth agent queue (Phase 1: Stop the bleeding).
 *
 *   invoice.payment_failed            → queue a recovery row (stage dunning_day0) for a Mindy app subscription
 *   invoice.paid                      → close that customer's open recovery rows
 *   customer.subscription.deleted     → close them too
 *   customer.subscription.updated     → cancel_at_period_end turned ON for a Mindy app plan = a cancel click:
 *                                       Slack alert to a human. No agent ever answers a cancel.
 *
 * Inert unless GROWTH_AGENT_QUEUE='on'. NEVER throws into the webhook: billing must not depend on this.
 * Durable idempotency: the row's source_event_id is UNIQUE, so a redelivered event cannot queue twice.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMindyAppSubscription, MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import { sendOpsAlert } from '@/lib/ops-alert';
import { actionLabels, firstNameOf, formatMoney, type RecoveryFacts } from './core';
import { invoiceSubscriptionId } from './live-state';
import { closeOpenRecovery, enqueue, hasRecentDunning, recentEventTypes } from './queue';

export { invoiceSubscriptionId };

export const HOOK_EVENTS = new Set([
  'invoice.payment_failed',
  'invoice.paid',
  'customer.subscription.deleted',
  'customer.subscription.updated',
]);

export function growthQueueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GROWTH_AGENT_QUEUE === 'on';
}

const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === 'string' ? v : v?.id ?? null);

type LineShape = {
  description?: string | null;
  price?: { id?: string; product?: string | { id: string } | null } | null;
  pricing?: { price_details?: { price?: string | null; product?: string | null } | null } | null;
};

/**
 * Pure: the invoice line of the Mindy app plan — matched on the Mindy app product, or on a price of the Mindy
 * subscription's app item, in both the old (`price`) and new (`pricing.price_details`) line shapes. Null when no
 * line matches: an add-on or another product's line is never quoted as the plan.
 */
export function mindyPlanLine(invoice: Stripe.Invoice, appPriceIds: ReadonlySet<string> = new Set()): LineShape | null {
  const lines = (invoice.lines?.data ?? []) as unknown as LineShape[];
  return lines.find((l) => {
    const product = idOf(l.price?.product ?? null) ?? l.pricing?.price_details?.product ?? null;
    const price = l.price?.id ?? l.pricing?.price_details?.price ?? null;
    return product === MINDY_APP_PRODUCT || (!!price && appPriceIds.has(price));
  }) ?? null;
}

/** Pure: the facts a recovery writer may use, from the failed invoice + recent activity. */
export function recoveryFactsFromInvoice(
  invoice: Stripe.Invoice, eventTypes: string[] | null, now: Date, appPriceIds: ReadonlySet<string> = new Set()
): RecoveryFacts {
  const line = mindyPlanLine(invoice, appPriceIds);
  return {
    first_name: firstNameOf(invoice.customer_name),
    plan: (line?.description || '').replace(/^\d+\s*×\s*/, '').slice(0, 80) || null,
    amount_due: formatMoney(invoice.amount_due, invoice.currency),
    stage: 'dunning_day0',
    failed_at: now.toISOString(),
    attempt_count: typeof invoice.attempt_count === 'number' ? invoice.attempt_count : null,
    last_3_actions: eventTypes ? actionLabels(eventTypes) : [],
    actions_known: eventTypes !== null,
  };
}

/** Price ids of the Mindy app item(s) on a subscription (never its add-ons). */
function mindyAppPriceIds(sub: Stripe.Subscription): Set<string> {
  return new Set(sub.items.data.filter((i) => idOf(i.price?.product ?? null) === MINDY_APP_PRODUCT).map((i) => i.price.id).filter(Boolean));
}

/** Pure: is this subscription.updated a fresh cancel click? */
export function isCancelClick(event: Stripe.Event): boolean {
  if (event.type !== 'customer.subscription.updated') return false;
  const sub = event.data.object as Stripe.Subscription;
  const prev = (event.data.previous_attributes || {}) as Partial<Stripe.Subscription>;
  return sub.cancel_at_period_end === true && prev.cancel_at_period_end === false;
}

export async function growthAgentStripeHook(
  event: Stripe.Event,
  stripe: Stripe,
  sb: SupabaseClient,
  now: Date = new Date()
): Promise<void> {
  if (!growthQueueEnabled() || !HOOK_EVENTS.has(event.type)) return;
  try {
    if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice;
      const customer = idOf(invoice.customer as string | Stripe.Customer | null);
      const subId = invoiceSubscriptionId(invoice);
      const email = (invoice.customer_email || '').toLowerCase();
      if (!customer || !subId || !email) return;
      const sub = await stripe.subscriptions.retrieve(subId);
      if (!isMindyAppSubscription(sub)) return; // other products share this Stripe account
      // Stripe retries the card several times; each failure is a new event. One dunning sequence per episode:
      // skip if this customer already has a dunning row from the last 10 days, whatever its status.
      if (await hasRecentDunning(sb, customer, now)) return;
      const types = await recentEventTypes(sb, email);
      await enqueue(sb, {
        workflow: 'recovery',
        stage: 'dunning_day0',
        customer_email: email,
        stripe_customer: customer,
        source_event_id: event.id,
        facts: recoveryFactsFromInvoice(invoice, types, now, mindyAppPriceIds(sub)) as unknown as Record<string, unknown>,
      });
      return;
    }

    // Only a Mindy app subscription's payment or end closes Mindy recovery rows: other products share this
    // Stripe account. An invoice with no subscription closes nothing (the sweep's live check still closes rows).
    if (event.type === 'invoice.paid') {
      const invoice = event.data.object as Stripe.Invoice;
      const customer = idOf(invoice.customer as string | Stripe.Customer | null);
      const subId = invoiceSubscriptionId(invoice);
      if (!customer || !subId) return;
      if (!isMindyAppSubscription(await stripe.subscriptions.retrieve(subId))) return;
      await closeOpenRecovery(sb, customer, `paid (${event.id})`);
      return;
    }

    if (event.type === 'customer.subscription.deleted') {
      const sub = event.data.object as Stripe.Subscription;
      const customer = idOf(sub.customer as string | Stripe.Customer);
      if (customer && isMindyAppSubscription(sub)) await closeOpenRecovery(sb, customer, `subscription ended (${event.id})`);
      return;
    }

    if (isCancelClick(event)) {
      const sub = event.data.object as Stripe.Subscription;
      if (!isMindyAppSubscription(sub)) return;
      const customer = idOf(sub.customer as string | Stripe.Customer);
      const c = customer ? await stripe.customers.retrieve(customer) : null;
      const who = c && !(c as Stripe.DeletedCustomer).deleted ? ((c as Stripe.Customer).email || customer) : customer;
      const price = sub.items.data[0]?.price;
      const amount = formatMoney(price?.unit_amount ?? null, price?.currency) || 'unknown amount';
      const periodEnd = (sub.items.data[0] as unknown as { current_period_end?: number } | undefined)?.current_period_end;
      const alert = await sendOpsAlert({
        subject: `Cancel click: ${who}`,
        html: `<p><b>${who}</b> just turned on cancel-at-period-end for Mindy (${amount}/${price?.recurring?.interval || '?'}). `
          + `Access ends ${periodEnd ? new Date(periodEnd * 1000).toDateString() : 'at period end'}.</p>`
          + `<p>A human should reach out. No agent will contact them.</p><p>Event: ${event.id}</p>`,
        alertKey: 'growth_cancel_click',
      });
      if (!alert.ok) console.error('[growth-agents] cancel-click alert NOT delivered:', event.id, alert.error);
    }
  } catch (err) {
    console.error('[growth-agents] stripe hook failed (webhook unaffected):', event.type, event.id, err instanceof Error ? err.message : err);
  }
}
