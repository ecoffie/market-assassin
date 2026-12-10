/**
 * Standalone Pro credit add-on checkout (Settings → Billing), created on the server.
 *
 * The add-on used to be sold from a reusable Stripe Payment Link, so a Billing tab opened before
 * another tab finished the combined Pro + add-on checkout still offered it again. Ownership is now
 * re-read from Stripe at purchase time, across the caller's verified + linked emails, and the
 * checkout is created only when it is PROVEN the account does not already hold the add-on.
 * Every unreadable step refuses (unknown is never "does not own it").
 *
 * Concurrent / outstanding attempts for one account:
 *   - every checkout is created on the Stripe customer, so the account's open sessions can be listed;
 *   - an open session for the same add-on and interval is returned again (never a second session);
 *   - an open session for the same add-on at the OTHER interval is expired first, so two live
 *     checkouts for one add-on can never both be completed;
 *   - an idempotency key per (account, add-on, interval, minute) collapses simultaneous requests
 *     that cannot yet see each other's session.
 *
 * Credits are granted from the paid invoice by price id (stripe-subscription.ts), unchanged.
 */
import { createHash } from 'node:crypto';
import type Stripe from 'stripe';
import { listCustomerSubscriptions } from '@/lib/stripe/resolve-customer';
import type { ProCreditAddon } from './pro-credit-addons';

export const ADDON_CHECKOUT_SOURCE = 'billing_pro_addon';

const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'https://getmindy.ai';
export const ADDON_BILLING_URL = `${SITE}/app?panel=settings&section=credits&tab=billing`;

/** Statuses that can no longer hold or become the add-on. Everything else counts as owned. */
const DEAD_STATUSES = new Set<string>(['canceled', 'incomplete_expired']);
const MAX_OPEN_SESSION_PAGES = 5;
const IDEMPOTENCY_BUCKET_MS = 60_000;

export type AddonCheckoutResult =
  | { ok: true; url: string; reused: boolean }
  | { ok: false; code: 'addon_already_active'; httpStatus: 409; message: string }
  | { ok: false; code: 'ownership_unverified' | 'checkout_unavailable'; httpStatus: 503; message: string };

const unverified = (message: string): AddonCheckoutResult => ({ ok: false, code: 'ownership_unverified', httpStatus: 503, message });

function priceIdOf(item: Stripe.SubscriptionItem): string | null {
  const price = item.price as Stripe.Price | string | null | undefined;
  return typeof price === 'string' ? price : price?.id ?? null;
}

interface Scan {
  owned: boolean;
  customerId: string | null;
}

/**
 * Does any Stripe customer behind `emails` hold this add-on (either interval)? Throws on any
 * incomplete read (more customers, subscriptions or items than one page returns).
 */
async function scanOwnership(stripe: Stripe, emails: string[], addon: ProCreditAddon, callerEmail: string): Promise<Scan> {
  const addonPriceIds = new Set([addon.monthlyPriceId, addon.annualPriceId]);
  const seen = new Set<string>();
  let customerId: string | null = null;
  for (const email of emails) {
    const customers = await stripe.customers.list({ email, limit: 100 });
    if (customers.has_more) throw new Error('Stripe customer list incomplete');
    for (const customer of customers.data) {
      if (customer.deleted || seen.has(customer.id)) continue;
      seen.add(customer.id);
      if (!customerId && email === callerEmail) customerId = customer.id;
      const subs = await listCustomerSubscriptions(stripe, customer.id);
      for (const sub of subs) {
        if (DEAD_STATUSES.has(sub.status)) continue;
        if (sub.items?.has_more) throw new Error(`Stripe subscription ${sub.id} items incomplete`);
        for (const item of sub.items?.data ?? []) {
          const id = priceIdOf(item);
          if (!id) throw new Error(`Stripe subscription ${sub.id} has an item without a price id`);
          if (addonPriceIds.has(id)) return { owned: true, customerId };
        }
      }
    }
  }
  return { owned: false, customerId };
}

/** Open add-on sessions on this customer, for this add-on. A partial listing is an error. */
async function openAddonSessions(stripe: Stripe, customerId: string, addon: ProCreditAddon): Promise<Stripe.Checkout.Session[]> {
  const out: Stripe.Checkout.Session[] = [];
  let startingAfter: string | undefined;
  for (let page = 0; page < MAX_OPEN_SESSION_PAGES; page++) {
    const res = await stripe.checkout.sessions.list({
      customer: customerId,
      status: 'open',
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    const batch = res.data ?? [];
    for (const s of batch) {
      if (s.metadata?.source === ADDON_CHECKOUT_SOURCE && s.metadata?.pro_addon === addon.id) out.push(s);
    }
    if (!res.has_more) return out;
    if (batch.length === 0) break;
    startingAfter = batch[batch.length - 1].id;
  }
  throw new Error('Stripe open checkout session list incomplete');
}

function idempotencyKey(parts: string[], now: number): string {
  const bucket = Math.floor(now / IDEMPOTENCY_BUCKET_MS);
  return `pro-addon:${createHash('sha256').update([...parts, String(bucket)].join('|')).digest('hex').slice(0, 40)}`;
}

/**
 * `emails` is the caller's COMPLETE verified + linked email list (getLinkedEmails with
 * requireComplete), `callerEmail` the signed-in address (its customer carries the checkout).
 */
export async function createProAddonCheckout(
  stripe: Stripe,
  input: { callerEmail: string; emails: string[]; addon: ProCreditAddon; annual: boolean; now?: number },
): Promise<AddonCheckoutResult> {
  const { addon, annual } = input;
  const now = input.now ?? Date.now();
  const callerEmail = input.callerEmail.toLowerCase().trim();
  const emails = Array.from(new Set([callerEmail, ...input.emails].map((e) => e.toLowerCase().trim()).filter(Boolean)));
  const interval = annual ? 'year' : 'month';
  const price = annual ? addon.annualPriceId : addon.monthlyPriceId;
  if (!price) return { ok: false, code: 'checkout_unavailable', httpStatus: 503, message: 'This add-on is not available right now.' };

  let scan: Scan;
  try {
    scan = await scanOwnership(stripe, emails, addon, callerEmail);
  } catch (e) {
    console.error('[billing/pro-addon-checkout] ownership lookup failed; refusing checkout:', e);
    return unverified('We could not confirm your current add-ons. Reload Billing and try again.');
  }
  if (scan.owned) {
    return { ok: false, code: 'addon_already_active', httpStatus: 409, message: 'You already have this add-on. Manage it in Billing.' };
  }

  try {
    let customerId = scan.customerId;
    if (!customerId) {
      const customer = await stripe.customers.create(
        { email: callerEmail },
        { idempotencyKey: idempotencyKey(['customer', callerEmail], now - (now % 86_400_000)) },
      );
      customerId = customer.id;
    }

    let reused: Stripe.Checkout.Session | null = null;
    for (const open of await openAddonSessions(stripe, customerId, addon)) {
      if (open.metadata?.interval === interval && open.url && !reused) {
        reused = open;
      } else {
        await stripe.checkout.sessions.expire(open.id);
      }
    }
    if (reused?.url) return { ok: true, url: reused.url, reused: true };

    const metadata = { pro_addon: addon.id, interval, source: ADDON_CHECKOUT_SOURCE };
    const session = await stripe.checkout.sessions.create(
      {
        mode: 'subscription',
        customer: customerId,
        line_items: [{ price, quantity: 1 }],
        subscription_data: { metadata },
        payment_method_collection: 'always',
        allow_promotion_codes: true,
        metadata,
        success_url: `${ADDON_BILLING_URL}&addon_checkout=success`,
        cancel_url: ADDON_BILLING_URL,
      },
      { idempotencyKey: idempotencyKey([callerEmail, addon.id, interval], now) },
    );
    if (!session.url) throw new Error('Checkout session has no url');
    return { ok: true, url: session.url, reused: false };
  } catch (e) {
    console.error('[billing/pro-addon-checkout] checkout creation failed; refusing:', e);
    return { ok: false, code: 'checkout_unavailable', httpStatus: 503, message: 'Checkout is unavailable right now. Try again shortly.' };
  }
}
