/**
 * Stripe TEST-MODE return path for the combined Pro + add-on checkout, with Stripe mocked.
 *
 * Walks the same chain a real buyer takes and asserts each hand-off:
 *   1. anonymous buyer picks Pro + 3,000 → POST /api/checkout/pro-credits creates the Checkout Session
 *      (captured, not sent anywhere) with the paid-signup return URL and metadata.tier;
 *   2. Stripe "completes" it: the fake subscription holds exactly the session's line items
 *      (Pro $149 + Mid $249 = $398/mo, trialing — no bundle discount);
 *   3. the Billing read (listLiveSubscriptions, what GET /api/app/billing/subscriptions returns)
 *      lists the add-on as owned on that subscription;
 *   4. a Billing tab that loaded BEFORE the purchase (stale) cannot buy the same add-on again:
 *      the server-side check refuses it and creates no session, while another add-on is still allowed.
 *
 * What this CANNOT prove (hosted Stripe page, webhook delivery with a real signature, the browser
 * return into /app/signup) is listed in docs/runbooks/pro-addon-checkout-test-mode.md.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { addonById } from '@/lib/billing/pro-credit-addons';
import { MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import { createProAddonCheckout } from '@/lib/billing/pro-addon-checkout';
import { listLiveSubscriptions } from '@/lib/billing/subscription-list';

const PRO_MONTHLY = { id: 'price_pro_mo', unit_amount: 14900, recurring: { interval: 'month' }, product: MINDY_APP_PRODUCT, currency: 'usd' };
const MID = addonById('mid')!;
const ENTRY = addonById('entry')!;

const h = vi.hoisted(() => ({
  captured: [] as Array<Record<string, unknown>>,
  customers: [] as Array<{ id: string; email: string }>,
  subs: [] as Array<Record<string, unknown>>,
  sessionCreate: vi.fn(),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    prices: { list: async () => ({ data: [PRO_MONTHLY] }) },
    checkout: { sessions: { create: h.sessionCreate } },
    customers: { list: async ({ email }: { email: string }) => ({ data: h.customers.filter((c) => c.email === email), has_more: false }) },
    subscriptions: { list: async () => ({ data: h.subs, has_more: false }) },
  }),
}));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => 'free' }));
vi.mock('@/lib/access/require-pro', () => ({ isProEmail: async () => false }));
vi.mock('@/lib/access/resolve-access', () => ({ resolveAccessTriState: async () => ({ level: 'free', source: 'none', trialEndsAt: null }) }));
vi.mock('@/lib/mcp/payer', () => ({ resolvePayer: async () => ({ kind: 'personal' }) }));
vi.mock('@/lib/api-auth', () => ({ verifyUserSession: async () => ({ authenticated: false, email: null, reason: 'missing' }) }));
vi.mock('@/lib/mindy/linked-emails', () => ({ getLinkedEmails: async (e: string) => [e] }));
vi.mock('@/lib/two-factor-session', () => ({
  getTwoFactorTokenFromRequest: () => null,
  verifyTwoFactorSessionToken: () => ({ valid: false }),
}));

const priceById = new Map<string, Record<string, unknown>>([
  [PRO_MONTHLY.id, PRO_MONTHLY],
  [MID.monthlyPriceId, { id: MID.monthlyPriceId, unit_amount: MID.monthlyUsd * 100, recurring: { interval: 'month' }, product: 'prod_mcp', currency: 'usd' }],
  [ENTRY.monthlyPriceId, { id: ENTRY.monthlyPriceId, unit_amount: ENTRY.monthlyUsd * 100, recurring: { interval: 'month' }, product: 'prod_mcp', currency: 'usd' }],
]);

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv('STRIPE_PRO_PRICE_MONTHLY', '');
  h.captured = [];
  h.customers = [];
  h.subs = [];
  h.sessionCreate.mockReset();
  h.sessionCreate.mockImplementation(async (params: Record<string, unknown>) => {
    h.captured.push(params);
    return { id: 'cs_test_return_1', url: 'https://checkout.stripe.com/c/pay/cs_test_return_1' };
  });
});

function fakeStripeFromState() {
  return {
    customers: { list: async ({ email }: { email: string }) => ({ data: h.customers.filter((c) => c.email === email), has_more: false }) },
    subscriptions: { list: async () => ({ data: h.subs, has_more: false }) },
    products: { retrieve: async () => ({ deleted: false, name: 'Mindy' }) },
    checkout: { sessions: { list: async () => ({ data: [], has_more: false }), create: vi.fn(async () => ({ id: 'cs_test_addon_1', url: 'https://checkout.stripe.com/c/pay/cs_test_addon_1' })), expire: vi.fn() } },
  } as unknown as Stripe;
}

describe('Pro + add-on checkout: return path (Stripe mocked)', () => {
  it('session → completed subscription → Billing shows the add-on → a stale tab cannot buy it again', async () => {
    const { POST } = await import('./route');
    const res = await POST(new NextRequest('https://getmindy.ai/api/checkout/pro-credits?addon=mid&billing=monthly', { method: 'POST' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_return_1');

    // 1. What the buyer is sent to, and where Stripe returns them.
    const [session] = h.captured as Array<{
      line_items: Array<{ price: string; quantity: number }>;
      metadata: Record<string, string>;
      subscription_data: { trial_period_days: number };
      success_url: string;
    }>;
    expect(session.success_url).toBe('https://getmindy.ai/app/signup?paid=1');
    expect(session.metadata.tier).toBe('briefings_monthly');
    expect(session.subscription_data.trial_period_days).toBe(14);

    // 2. Stripe completes it: a trialing subscription with exactly those line items.
    h.customers.push({ id: 'cus_new', email: 'buyer@example.com' });
    h.subs.push({
      id: 'sub_new',
      status: 'trialing',
      trial_end: 1800000000,
      cancel_at_period_end: false,
      metadata: session.metadata,
      items: { has_more: false, data: session.line_items.map((li) => ({ price: priceById.get(li.price), quantity: li.quantity })) },
    });

    // 3. Billing read: Pro + Mid at $398/mo (149 + 249, no bundle discount), add-on owned.
    const rows = await listLiveSubscriptions(fakeStripeFromState(), ['buyer@example.com']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'sub_new', kind: 'app', status: 'trialing', amount: 398, interval: 'month', creditAddonIds: ['mid'] });

    // 4. A tab that loaded before step 2 still offers the add-on; the server refuses it.
    const stripe = fakeStripeFromState();
    const stale = await createProAddonCheckout(stripe, { callerEmail: 'buyer@example.com', emails: ['buyer@example.com'], addon: MID, annual: false, now: Date.UTC(2026, 11, 10) });
    expect(stale).toMatchObject({ ok: false, code: 'addon_already_active', httpStatus: 409 });
    expect((stripe.checkout.sessions.create as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();

    // Another add-on is still sellable (one subscription per add-on, no bundle surprise).
    const other = await createProAddonCheckout(stripe, { callerEmail: 'buyer@example.com', emails: ['buyer@example.com'], addon: ENTRY, annual: false, now: Date.UTC(2026, 11, 10) });
    expect(other).toMatchObject({ ok: true });
  });

  it('the annual Pro + add-on session returns to the same paid signup and keeps briefings_annual', async () => {
    vi.stubEnv('STRIPE_PRO_PRICE_ANNUAL', 'price_pro_yr');
    const { POST } = await import('./route');
    const res = await POST(new NextRequest('https://getmindy.ai/api/checkout/pro-credits?addon=mid&billing=annual', { method: 'POST' }));
    expect(res.status).toBe(303);
    expect(h.captured[0]).toMatchObject({
      success_url: 'https://getmindy.ai/app/signup?paid=1',
      metadata: { tier: 'briefings_annual', pro_addon: 'mid' },
      line_items: [{ price: 'price_pro_yr', quantity: 1 }, { price: MID.annualPriceId, quantity: 1 }],
    });
  });
});
