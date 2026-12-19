/**
 * /api/checkout/pro-credits — ONE Stripe checkout for Pro + credit add-on.
 *
 * Verifies:
 *   1. GET never creates a Stripe Checkout Session (redirects 303 to /pricing so crawlers/bots
 *      and link-preview fetchers cannot mint abandoned sessions).
 *   2. POST resolves the single active $149/mo ($1,490/yr) Pro price on MINDY_APP_PRODUCT,
 *      creates a two-item subscription Checkout Session on the 14-day trial with Pro first,
 *      metadata.tier = briefings_monthly / briefings_annual, and redirects 303 to session.url.
 *   3. Env overrides (STRIPE_PRO_PRICE_MONTHLY / STRIPE_PRO_PRICE_ANNUAL) skip prices.list.
 *   4. Ambiguous (0 or 2+) Pro prices, unknown add-ons, or Stripe errors fail safe to the plain
 *      Pro trial link without creating a session.
 *   5. Repeat-trial & unreadable-eligibility validation when caller identity is known (verified MI
 *      HMAC token via form/header/cookie or Supabase session): blocks existing paid/trial/prior-trial
 *      callers and fails closed on unreadable plan/auth/Stripe checks without creating a trial session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { addonById } from '@/lib/billing/pro-credit-addons';
import { MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import { TRIAL_AGAIN_URL } from '@/lib/billing/trial-repeat-guard';
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';

const h = vi.hoisted(() => ({
  pricesList: vi.fn(),
  sessionsCreate: vi.fn(),
  customersList: vi.fn(),
  subscriptionsList: vi.fn(),
  resolvePlan: vi.fn(),
  isProEmail: vi.fn(),
  resolveAccessTriState: vi.fn(),
  resolvePayer: vi.fn(),
  verifyUserSession: vi.fn(),
  getLinkedEmails: vi.fn(),
  verifyTwoFactorSessionToken: vi.fn(),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    prices: { list: h.pricesList },
    checkout: { sessions: { create: h.sessionsCreate } },
    customers: { list: h.customersList },
    subscriptions: { list: h.subscriptionsList },
  }),
}));
vi.mock('@/lib/access/current-plan', () => ({
  resolvePlan: (...args: unknown[]) => h.resolvePlan(...args),
}));
vi.mock('@/lib/access/require-pro', () => ({
  isProEmail: (...args: unknown[]) => h.isProEmail(...args),
}));
vi.mock('@/lib/access/resolve-access', () => ({
  resolveAccessTriState: (...args: unknown[]) => h.resolveAccessTriState(...args),
}));
vi.mock('@/lib/mcp/payer', () => ({
  resolvePayer: (...args: unknown[]) => h.resolvePayer(...args),
}));
vi.mock('@/lib/api-auth', () => ({
  verifyUserSession: (...args: unknown[]) => h.verifyUserSession(...args),
}));
vi.mock('@/lib/mindy/linked-emails', () => ({
  getLinkedEmails: (...args: unknown[]) => h.getLinkedEmails(...args),
}));
vi.mock('@/lib/two-factor-session', () => ({
  getTwoFactorTokenFromRequest: (req: NextRequest) =>
    req.headers.get('x-mi-auth-token') || req.cookies.get('mi_beta_auth_token')?.value || null,
  verifyTwoFactorSessionToken: (...args: unknown[]) => h.verifyTwoFactorSessionToken(...args),
}));
vi.mock('@/lib/signup-events', () => ({
  scheduleCheckoutStarted: vi.fn((..._args: unknown[]) => undefined),
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv('STRIPE_PRO_PRICE_MONTHLY', '');
  vi.stubEnv('STRIPE_PRO_PRICE_ANNUAL', '');
  h.verifyTwoFactorSessionToken.mockReturnValue({ valid: false });
  h.verifyUserSession.mockResolvedValue({ authenticated: false, email: null, reason: 'missing' });
  h.resolvePlan.mockResolvedValue('free');
  h.isProEmail.mockResolvedValue(false);
  h.resolveAccessTriState.mockResolvedValue({ level: 'free', source: 'none', trialEndsAt: null });
  h.resolvePayer.mockResolvedValue({ kind: 'personal' });
  h.getLinkedEmails.mockImplementation(async (email: string) => [email]);
  h.customersList.mockResolvedValue({ data: [], has_more: false });
  h.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
  h.pricesList.mockResolvedValue({
    data: [
      { id: 'price_pro_mo', unit_amount: 14900, recurring: { interval: 'month' } },
      { id: 'price_pro_yr', unit_amount: 149000, recurring: { interval: 'year' } },
      { id: 'price_team_mo', unit_amount: 49900, recurring: { interval: 'month' } },
    ],
  });
  h.sessionsCreate.mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function formPost(fields: Record<string, string>, headers: Record<string, string> = {}) {
  const body = new URLSearchParams(fields).toString();
  return new NextRequest('https://getmindy.ai/api/checkout/pro-credits', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body,
  });
}

describe('/api/checkout/pro-credits', () => {
  it('GET redirects to /pricing without creating a Stripe Checkout Session', async () => {
    const { GET } = await import('./route');
    const res = await GET();
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://getmindy.ai/pricing');
    expect(h.sessionsCreate).not.toHaveBeenCalled();
    expect(h.pricesList).not.toHaveBeenCalled();
  });

  it('POST creates one two-item monthly Pro + add-on trial Checkout Session and redirects 303', async () => {
    const { POST } = await import('./route');
    const growth = addonById('growth')!;
    const res = await POST(formPost({ addon: 'growth', billing: 'monthly' }));

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(h.pricesList).toHaveBeenCalledWith({
      product: MINDY_APP_PRODUCT, active: true, type: 'recurring', limit: 100,
    });
    expect(h.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'subscription',
      line_items: [{ price: 'price_pro_mo', quantity: 1 }, { price: growth.monthlyPriceId, quantity: 1 }],
      subscription_data: {
        trial_period_days: 14,
        metadata: { tier: 'briefings_monthly', pro_addon: 'growth', source: 'pricing_pro_card' },
      },
      payment_method_collection: 'always',
      allow_promotion_codes: true,
      metadata: { tier: 'briefings_monthly', pro_addon: 'growth', source: 'pricing_pro_card' },
      success_url: 'https://getmindy.ai/app/signup?paid=1',
      cancel_url: 'https://getmindy.ai/pricing',
    }));
  });

  it('POST creates one two-item annual Pro + add-on trial Checkout Session with briefings_annual', async () => {
    const { POST } = await import('./route');
    const mid = addonById('mid')!;
    const res = await POST(formPost({ addon: 'mid', billing: 'annual' }));

    expect(res.status).toBe(303);
    expect(h.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      line_items: [{ price: 'price_pro_yr', quantity: 1 }, { price: mid.annualPriceId, quantity: 1 }],
      metadata: { tier: 'briefings_annual', pro_addon: 'mid', source: 'pricing_pro_card' },
    }));
  });

  it('POST uses STRIPE_PRO_PRICE_MONTHLY override when set without calling prices.list', async () => {
    vi.stubEnv('STRIPE_PRO_PRICE_MONTHLY', 'price_env_pro_mo');
    const { POST } = await import('./route');
    const entry = addonById('entry')!;
    const res = await POST(formPost({ addon: 'entry', billing: 'monthly' }));

    expect(res.status).toBe(303);
    expect(h.pricesList).not.toHaveBeenCalled();
    expect(h.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      line_items: [{ price: 'price_env_pro_mo', quantity: 1 }, { price: entry.monthlyPriceId, quantity: 1 }],
    }));
  });

  it('POST fails safe to the plain Pro trial link when Pro price lookup is ambiguous (0 or 2 matches)', async () => {
    h.pricesList.mockResolvedValueOnce({
      data: [
        { id: 'price_pro_1', unit_amount: 14900, recurring: { interval: 'month' } },
        { id: 'price_pro_2', unit_amount: 14900, recurring: { interval: 'month' } },
      ],
    });
    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'mid', billing: 'monthly' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(PRO_TRIAL_MONTHLY);
    expect(h.sessionsCreate).not.toHaveBeenCalled();

    h.pricesList.mockResolvedValueOnce({ data: [] });
    const resAnnual = await POST(formPost({ addon: 'mid', billing: 'annual' }));
    expect(resAnnual.status).toBe(303);
    expect(resAnnual.headers.get('location')).toBe(PRO_TRIAL_ANNUAL);
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST fails safe to the plain Pro trial link on an unknown add-on id', async () => {
    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'agency', billing: 'monthly' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(PRO_TRIAL_MONTHLY);
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST blocks a signed-in user with an active trial (redirects to account setup, never creates a second trial)', async () => {
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'trialer@example.com' });
    h.customersList.mockResolvedValueOnce({ data: [{ id: 'cus_1', deleted: false }], has_more: false });
    h.subscriptionsList.mockResolvedValueOnce({
      data: [{ id: 'sub_trial', status: 'trialing', items: { data: [{ price: { product: MINDY_APP_PRODUCT } }] } }],
      has_more: false,
    });
    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`https://getmindy.ai${TRIAL_AGAIN_URL}`);
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST blocks a signed-in user already on Pro or with a prior Mindy trial (redirects to Billing, never creates a trial)', async () => {
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'pro@example.com' });
    h.resolvePlan.mockResolvedValueOnce('pro');
    const { POST } = await import('./route');
    const resPro = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(resPro.status).toBe(303);
    expect(resPro.headers.get('location')).toBe('https://getmindy.ai/app?panel=settings&section=credits&tab=billing');
    expect(h.sessionsCreate).not.toHaveBeenCalled();

    // Free plan now, but has a prior canceled trial on Stripe:
    h.resolvePlan.mockResolvedValueOnce('free');
    h.customersList.mockResolvedValueOnce({ data: [{ id: 'cus_2', deleted: false }], has_more: false });
    h.subscriptionsList.mockResolvedValueOnce({
      data: [{
        id: 'sub_old',
        status: 'canceled',
        trial_start: 1700000000,
        items: { data: [{ price: { product: MINDY_APP_PRODUCT } }] },
      }],
      has_more: false,
    });
    const resPrior = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(resPrior.status).toBe(303);
    expect(resPrior.headers.get('location')).toBe('https://getmindy.ai/app?panel=settings&section=credits&tab=billing');
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST fails closed (no trial session, no fallback trial link) when eligibility is unreadable (auth, plan, or Stripe error)', async () => {
    const { POST } = await import('./route');

    // 1) Auth service unavailable
    h.verifyUserSession.mockResolvedValueOnce({ authenticated: false, email: null, reason: 'unavailable' });
    const resAuth = await POST(formPost({ addon: 'mid', billing: 'monthly' }));
    expect(resAuth.status).toBe(303);
    expect(resAuth.headers.get('location')).toBe('https://getmindy.ai/pricing?trial_check=unavailable');
    expect(h.sessionsCreate).not.toHaveBeenCalled();

    // 2) resolvePlan throws
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'u@example.com' });
    h.resolvePlan.mockRejectedValueOnce(new Error('db timeout'));
    const resPlan = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(resPlan.status).toBe(303);
    expect(resPlan.headers.get('location')).toBe('https://getmindy.ai/pricing?trial_check=unavailable');
    expect(h.sessionsCreate).not.toHaveBeenCalled();

    // 3) Entitlement source returns unknown (e.g. resolveAccessTriState degraded while plan says free)
    h.resolvePlan.mockResolvedValueOnce('free');
    h.resolveAccessTriState.mockResolvedValueOnce({ level: 'unknown', source: 'unknown', trialEndsAt: null });
    const resUnknown = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(resUnknown.status).toBe(303);
    expect(resUnknown.headers.get('location')).toBe('https://getmindy.ai/pricing?trial_check=unavailable');
    expect(h.sessionsCreate).not.toHaveBeenCalled();

    // 4) Stripe subscriptions lookup throws
    h.resolvePlan.mockResolvedValueOnce('free');
    h.customersList.mockResolvedValueOnce({ data: [{ id: 'cus_err', deleted: false }], has_more: false });
    h.subscriptionsList.mockRejectedValueOnce(new Error('stripe 503'));
    const resStripe = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(resStripe.status).toBe(303);
    expect(resStripe.headers.get('location')).toBe('https://getmindy.ai/pricing?trial_check=unavailable');
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST refuses checkout with 503 when linked-email lookup fails (never creates a Stripe session)', async () => {
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'signin@example.com' });
    h.resolvePlan.mockResolvedValueOnce('free');
    // Simulate real getLinkedEmails behavior on DB failure: throws only when requireComplete is true,
    // otherwise silently degrades to [callerEmail] and would miss a Pro subscription on a linked address.
    h.getLinkedEmails.mockImplementationOnce(async (email: string, opts?: { requireComplete?: boolean }) => {
      if (opts?.requireComplete) throw new Error('Linked billing addresses unavailable');
      return [email];
    });
    h.customersList.mockImplementation(async ({ email }: { email: string }) =>
      email === 'linked-pro@example.com'
        ? { data: [{ id: 'cus_linked_pro', deleted: false }], has_more: false }
        : { data: [], has_more: false },
    );
    h.subscriptionsList.mockResolvedValue({
      data: [{ id: 'sub_linked_pro', status: 'active', items: { data: [{ price: { product: MINDY_APP_PRODUCT } }] } }],
      has_more: false,
    });

    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual(expect.objectContaining({
      success: false,
      error: expect.stringMatching(/linked billing addresses/i),
    }));
    expect(h.getLinkedEmails).toHaveBeenCalledWith('signin@example.com', { requireComplete: true });
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST refuses checkout when an existing Mindy Pro subscription sits on a verified linked email', async () => {
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'signin@example.com' });
    h.resolvePlan.mockResolvedValueOnce('free');
    h.getLinkedEmails.mockResolvedValueOnce(['signin@example.com', 'linked-pro@example.com']);
    h.customersList.mockImplementation(async ({ email }: { email: string }) =>
      email === 'linked-pro@example.com'
        ? { data: [{ id: 'cus_linked_pro', deleted: false }], has_more: false }
        : { data: [], has_more: false },
    );
    h.subscriptionsList.mockResolvedValueOnce({
      data: [{ id: 'sub_linked_pro', status: 'active', items: { data: [{ price: { product: MINDY_APP_PRODUCT } }] } }],
      has_more: false,
    });

    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'mid', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://getmindy.ai/app?panel=settings&section=credits&tab=billing');
    expect(h.getLinkedEmails).toHaveBeenCalledWith('signin@example.com', { requireComplete: true });
    expect(h.sessionsCreate).not.toHaveBeenCalled();
  });

  it('POST allows a verified free user with no prior/live Mindy app trial and prefills customer_email', async () => {
    h.verifyTwoFactorSessionToken.mockReturnValue({ valid: true, email: 'free@example.com' });
    h.resolvePlan.mockResolvedValueOnce('free');
    h.getLinkedEmails.mockResolvedValueOnce(['free@example.com', 'linked-free@example.com']);
    h.customersList.mockResolvedValue({ data: [], has_more: false });
    const { POST } = await import('./route');
    const res = await POST(formPost({ addon: 'entry', billing: 'monthly', mi_token: 'signed.tok' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(h.getLinkedEmails).toHaveBeenCalledWith('free@example.com', { requireComplete: true });
    expect(h.sessionsCreate).toHaveBeenCalledWith(expect.objectContaining({
      customer_email: 'free@example.com',
    }));
  });

  it('POST logs a checkout_started event when a Stripe session is created (Phase 2: checkout step logging)', async () => {
    const { POST } = await import('./route');
    const { scheduleCheckoutStarted } = await import('@/lib/signup-events');
    const res = await POST(formPost({ addon: 'growth', billing: 'monthly' }));
    expect(res.status).toBe(303);
    expect(scheduleCheckoutStarted).toHaveBeenCalledWith(
      'mindy-pro-month',
      'pricing_pro_card',
      { addon: 'growth', billing: 'monthly', tier: 'briefings_monthly', stripe_session_id: 'cs_test_1' },
      null,
    );
  });

  it('POST does NOT log checkout_started when no Stripe session is created (fallback or ineligible)', async () => {
    const { POST } = await import('./route');
    const { scheduleCheckoutStarted } = await import('@/lib/signup-events');
    // Unknown add-on → fallback redirect, no session, no event
    const res = await POST(formPost({ addon: 'agency', billing: 'monthly' }));
    expect(res.status).toBe(303);
    expect(h.sessionsCreate).not.toHaveBeenCalled();
    expect(scheduleCheckoutStarted).not.toHaveBeenCalled();
  });
});
