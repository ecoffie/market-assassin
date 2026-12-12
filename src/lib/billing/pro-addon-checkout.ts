/**
 * Standalone Pro credit add-on checkout (Settings → Billing), created on the server.
 *
 * The add-on used to be sold from a reusable Stripe Payment Link, so a Billing tab opened before
 * another tab finished the combined Pro + add-on checkout still offered it again. Ownership is now
 * re-read from Stripe at purchase time, across the caller's verified + linked emails, and the
 * checkout is created only when it is PROVEN the account does not already hold the add-on.
 * Every unreadable step refuses (unknown is never "does not own it").
 *
 * Concurrent / outstanding attempts for one account. There is no cross-request lock, so the
 * guarantee is reconciliation, not luck: AT MOST ONE open add-on session survives a request.
 *   - open add-on sessions are looked up on EVERY Stripe customer behind the caller's emails;
 *     a same-interval one is reused, any other (other interval, duplicates) is expired first;
 *   - a new session is created on the customer that holds the account's subscription (the
 *     existing resolvePreferredLinkedCustomer / getOrCreateStripeCustomerId pattern);
 *   - after creating, the open sessions are listed again. The oldest (created, id) wins and every
 *     other one is expired, so two requests that raced (monthly + annual, or the same interval)
 *     converge on one completable session; the loser is told to retry, or handed the winner's URL
 *     when the interval matches;
 *   - no idempotency key is used, so a URL is never replayed after its session was expired.
 *
 * Credits are granted from the paid invoice by price id (stripe-subscription.ts), unchanged.
 */
import type Stripe from 'stripe';
import {
  getOrCreateStripeCustomerId,
  listCustomerSubscriptions,
  resolvePreferredLinkedCustomer,
} from '@/lib/stripe/resolve-customer';
import type { ProCreditAddon } from './pro-credit-addons';

export const ADDON_CHECKOUT_SOURCE = 'billing_pro_addon';

const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'https://getmindy.ai';
export const ADDON_BILLING_URL = `${SITE}/app?panel=settings&section=credits&tab=billing`;

/** Statuses that can no longer hold or become the add-on. Everything else counts as owned. */
const DEAD_STATUSES = new Set<string>(['canceled', 'incomplete_expired']);
const MAX_OPEN_SESSION_PAGES = 5;

export type AddonCheckoutResult =
  | { ok: true; url: string; reused: boolean }
  | { ok: false; code: 'addon_already_active'; httpStatus: 409; message: string }
  | { ok: false; code: 'ownership_unverified' | 'checkout_unavailable' | 'checkout_busy'; httpStatus: 503; message: string };

const unverified = (message: string): AddonCheckoutResult => ({ ok: false, code: 'ownership_unverified', httpStatus: 503, message });
const busy: AddonCheckoutResult = {
  ok: false,
  code: 'checkout_busy',
  httpStatus: 503,
  message: 'Another checkout for this add-on is being opened. Try again in a moment.',
};

function priceIdOf(item: Stripe.SubscriptionItem): string | null {
  const price = item.price as Stripe.Price | string | null | undefined;
  return typeof price === 'string' ? price : price?.id ?? null;
}

/** Every Stripe customer id behind these emails. Throws when the list is incomplete. */
async function customerIdsFor(stripe: Stripe, emails: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const email of emails) {
    const customers = await stripe.customers.list({ email, limit: 100 });
    if (customers.has_more) throw new Error('Stripe customer list incomplete');
    for (const customer of customers.data) if (!customer.deleted) ids.add(customer.id);
  }
  return [...ids];
}

/** Does any of these customers hold this add-on (either interval)? Throws on any incomplete read. */
async function holdsAddon(stripe: Stripe, customerIds: string[], addon: ProCreditAddon): Promise<boolean> {
  const addonPriceIds = new Set([addon.monthlyPriceId, addon.annualPriceId]);
  for (const customerId of customerIds) {
    const subs = await listCustomerSubscriptions(stripe, customerId);
    for (const sub of subs) {
      if (DEAD_STATUSES.has(sub.status)) continue;
      if (sub.items?.has_more) throw new Error(`Stripe subscription ${sub.id} items incomplete`);
      for (const item of sub.items?.data ?? []) {
        const id = priceIdOf(item);
        if (!id) throw new Error(`Stripe subscription ${sub.id} has an item without a price id`);
        if (addonPriceIds.has(id)) return true;
      }
    }
  }
  return false;
}

/** Open add-on sessions on ANY of these customers, oldest first (created, then id). A partial listing is an error. */
async function openAddonSessions(stripe: Stripe, customerIds: string[], addon: ProCreditAddon): Promise<Stripe.Checkout.Session[]> {
  const out = new Map<string, Stripe.Checkout.Session>();
  for (const customer of customerIds) {
    let startingAfter: string | undefined;
    let complete = false;
    for (let page = 0; page < MAX_OPEN_SESSION_PAGES; page++) {
      const res = await stripe.checkout.sessions.list({
        customer,
        status: 'open',
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      const batch = res.data ?? [];
      for (const s of batch) {
        if (s.metadata?.source === ADDON_CHECKOUT_SOURCE && s.metadata?.pro_addon === addon.id) out.set(s.id, s);
      }
      if (!res.has_more) { complete = true; break; }
      if (batch.length === 0) break;
      startingAfter = batch[batch.length - 1].id;
    }
    if (!complete) throw new Error('Stripe open checkout session list incomplete');
  }
  return sortOldestFirst([...out.values()]);
}

function sortOldestFirst(sessions: Stripe.Checkout.Session[]): Stripe.Checkout.Session[] {
  return sessions.sort((a, b) => (a.created ?? 0) - (b.created ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Expire an open session. Returns false when it can no longer be expired because it was already
 * COMPLETED (paid) in the meantime; an already expired session counts as expired. Any other
 * failure throws.
 */
async function expireSession(stripe: Stripe, id: string): Promise<boolean> {
  try {
    await stripe.checkout.sessions.expire(id);
    return true;
  } catch (e) {
    const current = await stripe.checkout.sessions.retrieve(id).catch(() => null);
    if (current?.status === 'expired') return true;
    if (current?.status === 'complete') return false;
    throw e;
  }
}

/**
 * `emails` is the caller's COMPLETE verified + linked email list (getLinkedEmails with
 * requireComplete), `callerEmail` the signed-in address (listed first when picking the customer).
 */
export async function createProAddonCheckout(
  stripe: Stripe,
  input: { callerEmail: string; emails: string[]; addon: ProCreditAddon; annual: boolean },
): Promise<AddonCheckoutResult> {
  const { addon, annual } = input;
  const callerEmail = input.callerEmail.toLowerCase().trim();
  const emails = Array.from(new Set([callerEmail, ...input.emails].map((e) => e.toLowerCase().trim()).filter(Boolean)));
  const interval = annual ? 'year' : 'month';
  const price = annual ? addon.annualPriceId : addon.monthlyPriceId;
  if (!price) return { ok: false, code: 'checkout_unavailable', httpStatus: 503, message: 'This add-on is not available right now.' };

  let customerIds: string[];
  try {
    customerIds = await customerIdsFor(stripe, emails);
    if (await holdsAddon(stripe, customerIds, addon)) {
      return { ok: false, code: 'addon_already_active', httpStatus: 409, message: 'You already have this add-on. Manage it in Billing.' };
    }
  } catch (e) {
    console.error('[billing/pro-addon-checkout] ownership lookup failed; refusing checkout:', e);
    return unverified('We could not confirm your current add-ons. Reload Billing and try again.');
  }

  try {
    const outstanding = await openAddonSessions(stripe, customerIds, addon);
    const keeper = outstanding.find((s) => s.metadata?.interval === interval && s.url) ?? null;
    for (const other of outstanding) {
      if (other.id === keeper?.id) continue;
      if (!(await expireSession(stripe, other.id))) return busy;
    }
    if (keeper?.url) return { ok: true, url: keeper.url, reused: true };

    const preferred = (await resolvePreferredLinkedCustomer(stripe, emails)).customer;
    const customerId = preferred?.id ?? (await getOrCreateStripeCustomerId(stripe, callerEmail)).customerId;

    const metadata = { pro_addon: addon.id, interval, source: ADDON_CHECKOUT_SOURCE };
    const mine = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata },
      payment_method_collection: 'always',
      allow_promotion_codes: true,
      metadata,
      success_url: `${ADDON_BILLING_URL}&addon_checkout=success`,
      cancel_url: ADDON_BILLING_URL,
    });
    if (!mine.url) throw new Error('Checkout session has no url');

    // Reconcile: a racing request may have created its own session. Oldest wins, the rest expire.
    const listed = await openAddonSessions(stripe, await customerIdsFor(stripe, emails), addon);
    const open = sortOldestFirst(listed.some((s) => s.id === mine.id) ? listed : [...listed, mine]);
    const winner = open[0];
    for (const loser of open.slice(1)) {
      if (!(await expireSession(stripe, loser.id)) && loser.id !== mine.id) return busy;
    }
    if (winner.id === mine.id) return { ok: true, url: mine.url, reused: false };
    if (winner.metadata?.interval === interval && winner.url) return { ok: true, url: winner.url, reused: true };
    return busy;
  } catch (e) {
    console.error('[billing/pro-addon-checkout] checkout creation failed; refusing:', e);
    return { ok: false, code: 'checkout_unavailable', httpStatus: 503, message: 'Checkout is unavailable right now. Try again shortly.' };
  }
}
