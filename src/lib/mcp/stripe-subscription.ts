/**
 * MCP annual subscription — grant credits when a subscription invoice is paid.
 *
 * The acquisition-surface Plus/Scale plans (/mcp/pricing) are ANNUAL subscriptions.
 * Stripe fires `invoice.paid` for BOTH the first charge (`billing_reason ===
 * 'subscription_create'`) and each yearly renewal (`subscription_cycle`); we grant
 * the plan's `creditsPerYear` on each. Idempotent by invoice id (applyCreditOnce),
 * so Stripe re-delivery can't double-grant, and a renewal (new invoice id) grants
 * fresh credits.
 *
 * Credits are resolved SERVER-SIDE from the plan config (matched by the invoice
 * line-item's Stripe price id, falling back to price/product metadata `plan`) — a
 * forged/unknown plan grants nothing. Never trusts a raw credit count off metadata.
 *
 * NOTE: the initial subscription checkout arrives as `checkout.session.completed`
 * with metadata type=mcp_subscription; that path is NOT a credit top-up, so the
 * top-up handler ignores it. The credit grant happens HERE on the paid invoice.
 */
import type Stripe from 'stripe';
import { subscriptionGrantForPriceId, subscriptionGrantForMeta, subscriptionPlan, type SubscriptionGrant } from './packages';
import { findPooledOrgBySubscription, replenishPool, isPoolSchemaMissing, subscriptionIdFromInvoice } from './team-pools';
import { applyCreditOnce } from './credits';
import { sendCreditReceiptEmail } from './credit-emails';
import { getStripe } from '@/lib/stripe';

export const MCP_SUBSCRIPTION_TYPE = 'mcp_subscription';

export interface McpSubInvoiceOutcome {
  handled: boolean; // false => not an MCP subscription invoice (caller continues normally)
  applied?: boolean; // true => credits granted; false => duplicate (already applied)
  credits?: number;
  email?: string;
  plan?: string;
  interval?: 'month' | 'year';
  error?: string;
}

type InvoiceLineLike = {
  price?: { id?: string; metadata?: Record<string, unknown> };
  metadata?: Record<string, unknown>;
  amount?: number;
  proration?: boolean;
  parent?: { subscription_item_details?: { proration?: boolean } | null } | null;
};

function isProrationLine(line: InvoiceLineLike): boolean {
  return line.proration === true || line.parent?.subscription_item_details?.proration === true;
}

/**
 * Resolve the credit grant from an invoice's line items. Tries the Stripe price id
 * first (authoritative — matched against SUBSCRIPTION_PLANS, which distinguishes
 * monthly vs annual credits), then price/line `plan`+`interval` metadata as a
 * fallback. Returns null if no line maps to an MCP subscription.
 *
 * When `requirePositiveNonProration` is true (used for `subscription_update` invoices,
 * e.g. ending a Pro + add-on trial early with `trial_end: 'now'`), only a paid
 * (`amount > 0`), non-proration plan line qualifies — mid-cycle prorations must never
 * trigger a full period credit grant.
 */
function grantFromInvoice(
  invoice: Stripe.Invoice,
  opts: { requirePositiveNonProration?: boolean } = {},
): SubscriptionGrant | null {
  const lines = invoice.lines?.data ?? [];
  for (const line of lines) {
    // The `price` field is present in API 2025-01-27; guard with `any` so a future
    // rename to `pricing` doesn't break the build (metadata fallback still catches it).
    const anyLine = line as unknown as InvoiceLineLike;
    // A credit add-on bought with a Pro trial (2026-11-23) is on a $0 trial line until the trial
    // ends: no credits for a line nobody paid for. Negative proration credit lines also skip.
    // A discount does not zero the line amount (discounts are separate), so a coupon never hides a paid plan.
    if (typeof anyLine.amount === 'number' && anyLine.amount <= 0) continue;
    if (opts.requirePositiveNonProration) {
      if (isProrationLine(anyLine)) continue;
      if (typeof anyLine.amount !== 'number' || !(anyLine.amount > 0)) continue;
    }
    const price = anyLine.price;
    const byId = subscriptionGrantForPriceId(price?.id);
    if (byId) return byId;

    for (const meta of [price?.metadata, anyLine.metadata]) {
      const plan = meta?.plan;
      if (typeof plan === 'string') {
        const interval = typeof meta?.interval === 'string' ? meta.interval : undefined;
        const byMeta = subscriptionGrantForMeta(plan, interval);
        if (byMeta) return byMeta;
      }
    }
  }
  return null;
}

/** Buyer email: invoice.customer_email, else the retrieved customer's email. */
async function resolveInvoiceEmail(invoice: Stripe.Invoice): Promise<string | null> {
  let email = invoice.customer_email || null;
  if (!email && invoice.customer) {
    try {
      const id = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer.id;
      const c = await getStripe().customers.retrieve(id);
      if (!('deleted' in c && c.deleted)) email = (c as Stripe.Customer).email || null;
    } catch (err) {
      console.error('[mcp:sub] customer fetch failed', invoice.id, err);
    }
  }
  return email ? email.trim().toLowerCase() : null;
}

/**
 * Grant credits IF this paid invoice is for an MCP subscription. Returns
 * handled=false for any other invoice so the caller's normal flow is unaffected.
 * Grants on the initial charge (`subscription_create`), each renewal (`subscription_cycle`),
 * and early trial end (`subscription_update` with a paid non-proration plan line);
 * idempotent by invoice id.
 */
export async function handleMcpSubscriptionInvoice(invoice: Stripe.Invoice): Promise<McpSubInvoiceOutcome> {
  const reason = invoice.billing_reason;
  const isUpdate = reason === 'subscription_update';
  if (reason !== 'subscription_create' && reason !== 'subscription_cycle' && !isUpdate) {
    return { handled: false };
  }
  if (isUpdate) {
    const amountPaid = (invoice as unknown as { amount_paid?: number | null }).amount_paid;
    if (typeof amountPaid === 'number' && amountPaid <= 0) return { handled: false };
  }

  const grant = grantFromInvoice(invoice, { requirePositiveNonProration: isUpdate });
  if (!grant) return { handled: false };

  const email = await resolveInvoiceEmail(invoice);
  if (!email) {
    console.error('[mcp:sub] no email on invoice', invoice.id);
    return { handled: true, plan: grant.planId, interval: grant.interval, error: 'no_email' };
  }

  // A subscription an admin configured as MULTI-SEAT funds its organization's POOL, and
  // replenishes MONTHLY even when billed annually (Eric, 2026-09-29) — so it never also
  // receives the personal (and, for annual, 12x up-front) grant below. The monthly cron
  // tops the pool up in later months.
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (subscriptionId) {
    try {
      const org = await findPooledOrgBySubscription(subscriptionId);
      if (org) {
        const r = await replenishPool(org);
        console.log(`[mcp:sub] pool ${org.orgId} +${r.granted} (${grant.planId}/${grant.interval}, applied=${r.applied}) invoice ${invoice.id}`);
        return { handled: true, applied: r.applied, credits: r.granted, email, plan: grant.planId, interval: grant.interval };
      }
    } catch (e) {
      if (!isPoolSchemaMissing(e)) {
        console.error('[mcp:sub] pool lookup failed, deferring to cron:', (e as Error).message);
        return { handled: true, plan: grant.planId, interval: grant.interval, error: 'pool_grant_failed' };
      }
    }
  }

  // Ledger reason encodes the interval so monthly vs annual grants are distinguishable.
  const ledgerReason = grant.interval === 'year' ? 'mcp_sub_annual' : 'mcp_sub_monthly';
  const { applied, newBalance } = await applyCreditOnce(invoice.id as string, email, grant.credits, ledgerReason);
  console.log(
    `[mcp:sub] ${email} +${grant.credits} (${grant.planId}/${grant.interval}, ${reason}, applied=${applied}, balance=${newBalance}) invoice ${invoice.id}`,
  );
  // Receipt only on a real grant (not a Stripe re-delivery). Never blocks the grant.
  if (applied) {
    const amountPaid = (invoice as unknown as { amount_paid?: number }).amount_paid;
    await sendCreditReceiptEmail({
      email,
      kind: 'subscription',
      credits: grant.credits,
      newBalance,
      amountUsd: typeof amountPaid === 'number' ? amountPaid / 100 : null,
      reference: invoice.number || (invoice.id as string),
      planLabel: subscriptionPlan(grant.planId)?.label ?? null,
      interval: grant.interval,
    });
  }
  return { handled: true, applied, credits: grant.credits, email, plan: grant.planId, interval: grant.interval };
}
