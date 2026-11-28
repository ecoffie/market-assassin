/**
 * Purchase attribution (Mindy / getmindy.ai side).
 *
 * Writes to the SAME shared Upstash store as govcon-funnels using an IDENTICAL
 * key format, so the unified /admin/purchases dashboard (hosted on
 * govcongiants.com) reads sales from both properties. This copy is backed by
 * @vercel/kv (already a dependency here) instead of @upstash/redis; the wire
 * format and key layout match the govcon-funnels lib exactly.
 *
 * Keep this file's key builder + index-member format in sync with
 * govcon-funnels/src/lib/purchase-attribution.ts.
 */
import { PRICE_LABEL } from '@/lib/mcp/packages';
import { kv } from '@vercel/kv';

const NS = 'gfd:purchase';
export const ATTR_COOKIE = 'gca_attr';

// This deployment represents getmindy.ai.
export const SITE = process.env.PURCHASE_SITE || 'mindy';

export type CheckoutProduct = {
  id: string;
  name: string;
  priceLabel: string;
  amountCents?: number;
  checkoutUrl: string;
  type: 'stripe_payment_link' | 'external';
};

// Mindy Pro + Team checkout targets. The IDs match the govcon-funnels map so
// cross-site product rollups aggregate cleanly. Pro monthly/annual point at the
// 14-day FREE-TRIAL links (2026-11-16) — the same links as /pricing
// (components/public-site/pricing/app-plan-links.ts). They used to point at the
// pay-today links, so the in-app upgrade button and the free-user upgrade emails
// never offered the trial. amountCents stays the post-trial price.
export const CHECKOUT_PRODUCTS: Record<string, CheckoutProduct> = {
  'mindy-pro-monthly': {
    id: 'mindy-pro-monthly',
    name: 'Mindy Pro Monthly',
    priceLabel: PRICE_LABEL.proMonthly,
    amountCents: 14900,
    checkoutUrl: 'https://buy.stripe.com/7sYcN64Au4QWcFv70QfnO18', // 14-day trial, then $149/mo
    type: 'stripe_payment_link',
  },
  'mindy-pro-annual': {
    id: 'mindy-pro-annual',
    name: 'Mindy Pro Annual',
    priceLabel: PRICE_LABEL.proAnnual,
    amountCents: 149000,
    checkoutUrl: 'https://buy.stripe.com/fZudRaff82IO48Z5WMfnO19', // 14-day trial, then $1,490/yr
    type: 'stripe_payment_link',
  },
  // Founders Lifetime $4,997 — capped founding cohort (100 seats). Same product
  // as bootcamp lifetime; grants briefings_lifetime. Matches historical course
  // lifetime price ($4,997). Stripe setup: see STRIPE-PRODUCTS.md.
  'founders-lifetime': {
    id: 'founders-lifetime',
    name: 'Mindy Founders Lifetime',
    priceLabel: `${PRICE_LABEL.lifetime} one-time`,
    amountCents: 499700,
    checkoutUrl: 'https://buy.stripe.com/28E00k6IC5V0fRH5WMfnO0G',
    type: 'stripe_payment_link',
  },
  // The $2,997 bootcamp special was DISCONTINUED 2026-07-05. These slugs are kept
  // alive (old links in already-sent emails still resolve) but now point at the
  // $4,997 Founders Lifetime product — no more $2,997 checkout is created.
  // (Stripe webhooks still recognize a historical 299700 charge to honor people
  // who already paid — that lives in the webhook routes, not here.)
  'bootcamp-lifetime': {
    id: 'founders-lifetime',
    name: 'Mindy Founders Lifetime',
    priceLabel: `${PRICE_LABEL.lifetime} one-time`,
    amountCents: 499700,
    checkoutUrl: 'https://buy.stripe.com/28E00k6IC5V0fRH5WMfnO0G',
    type: 'stripe_payment_link',
  },
  // Alias — older /lifetime page links and docs.
  'mindy-lifetime': {
    id: 'founders-lifetime',
    name: 'Mindy Founders Lifetime',
    priceLabel: `${PRICE_LABEL.lifetime} one-time`,
    amountCents: 499700,
    checkoutUrl: 'https://buy.stripe.com/28E00k6IC5V0fRH5WMfnO0G',
    type: 'stripe_payment_link',
  },
};

export type AttributionTouch = {
  url?: string;
  path?: string;
  referrer?: string;
  captured_at?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  gclid?: string;
  fbclid?: string;
  msclkid?: string;
};

export type AttributionState = {
  first_touch?: AttributionTouch;
  last_touch?: AttributionTouch;
  visit_count?: number;
  /** Partner referral code e.g. NCMBC — flows to Stripe checkout attribution */
  partner_code?: string;
  partner_slug?: string;
};

export type CheckoutStart = {
  id: string;
  product_id: string;
  product_name: string;
  product_price: string;
  amount_cents?: number;
  checkout_type: CheckoutProduct['type'];
  status: 'started' | 'completed' | 'failed';
  created_at: string;
  updated_at: string;
  source_url: string;
  attribution: AttributionState;
};

export type PurchaseRecord = {
  id: string;
  site?: string;
  event_id: string;
  event_type: string;
  status: 'paid' | 'failed' | 'open' | 'unknown';
  product_id: string;
  product_name: string;
  product_price?: string;
  amount_cents?: number;
  currency?: string;
  customer_email?: string;
  customer_name?: string;
  stripe_checkout_session_id?: string;
  stripe_payment_intent_id?: string;
  stripe_customer_id?: string;
  attribution_id?: string;
  attribution?: AttributionState;
  created_at: string;
  raw_created?: number;
};

const key = {
  checkout: (id: string) => `${NS}:${SITE}:checkout:${id}`,
  purchase: (site: string, id: string) => `${NS}:${site}:purchase:${id}`,
  purchases: () => `${NS}:purchases`,
};

export function parseAttributionCookie(raw: string | undefined | null): AttributionState {
  if (!raw) return {};
  try {
    return JSON.parse(decodeURIComponent(raw)) as AttributionState;
  } catch {
    try {
      return JSON.parse(raw) as AttributionState;
    } catch {
      return {};
    }
  }
}

export function buildStripeRedirectUrl(product: CheckoutProduct, attributionId: string): string {
  const url = new URL(product.checkoutUrl);
  url.searchParams.set('client_reference_id', attributionId);
  url.searchParams.set('gcaid', attributionId);
  return url.toString();
}

export async function createCheckoutStart(args: {
  product: CheckoutProduct;
  sourceUrl: string;
  attribution: AttributionState;
}): Promise<CheckoutStart> {
  const now = new Date().toISOString();
  const record: CheckoutStart = {
    id: crypto.randomUUID(),
    product_id: args.product.id,
    product_name: args.product.name,
    product_price: args.product.priceLabel,
    amount_cents: args.product.amountCents,
    checkout_type: args.product.type,
    status: 'started',
    created_at: now,
    updated_at: now,
    source_url: args.sourceUrl,
    attribution: args.attribution,
  };

  await kv.set(key.checkout(record.id), record, { ex: 180 * 24 * 60 * 60 });
  return record;
}

export async function getCheckoutStart(id: string | undefined | null): Promise<CheckoutStart | null> {
  if (!id) return null;
  return kv.get<CheckoutStart>(key.checkout(id));
}

export async function savePurchase(record: PurchaseRecord): Promise<void> {
  const site = record.site || SITE;
  const stamped: PurchaseRecord = { ...record, site };
  await kv.set(key.purchase(site, stamped.id), stamped);
  await kv.sadd(key.purchases(), `${site}:${stamped.id}`);
}
