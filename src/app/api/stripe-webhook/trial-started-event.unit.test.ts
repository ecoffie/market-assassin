/**
 * trial_started is emitted from the ACTIVE Stripe webhook (/api/stripe-webhook), the endpoint Stripe actually
 * calls on getmindy.ai. The retired /api/webhooks/stripe mirror has no Stripe endpoint (repair ledger
 * 2026-11-29), so an event recorded only there never fires in production. Drives the real route with mocked
 * Stripe / Supabase and pins: a Mindy Pro/Team trial checkout records one trial_started for its subscription,
 * a Stripe redelivery (already-processed session) still reaches the idempotent recorder, and a paid (active)
 * subscription, a non-Mindy subscription or a test-mode checkout records nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';

const h = vi.hoisted(() => ({
  recordTrialStarted: vi.fn(async () => 'recorded' as const),
  retrievedSub: null as Record<string, unknown> | null,
  purchaseExists: false,
}));

vi.mock('@/lib/signup-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/signup-events')>()),
  recordTrialStarted: h.recordTrialStarted,
}));
vi.mock('@vercel/kv', () => ({ kv: { get: vi.fn(async () => null), set: vi.fn(async () => 'OK'), del: vi.fn(async () => 1) } }));
vi.mock('@/lib/briefings/access', () => ({
  grantBriefingsAccess: vi.fn(async () => true),
  revokeBriefingsAccessBothSides: vi.fn(async () => ({ ok: true, wroteKv: true, wroteProfile: true, failures: [] })),
}));
vi.mock('@/lib/billing/trial-onboarding-emails', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/trial-onboarding-emails')>()),
  sendTrialStepEmail: vi.fn(async () => 'sent'),
}));
vi.mock('@/lib/mcp/trial-credits', () => ({ grantTrialCredits: vi.fn(async () => undefined) }));
vi.mock('@/lib/access/grant-audit', () => ({ recordAccessGrant: vi.fn(async () => undefined) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/stripe/subscription-mirror', () => ({ mirrorSubscription: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/mcp/credits', () => ({
  handleMcpCreditTopup: vi.fn(async () => ({ handled: false })),
  applyCreditOnce: vi.fn(async () => ({ applied: true, newBalance: 0 })),
}));
vi.mock('@/lib/mcp/autorecharge', () => ({
  handleAutoRechargeSetup: vi.fn(async () => false),
  clearPendingAutorechargeAttempt: vi.fn(async () => undefined),
}));
vi.mock('@/lib/purchase-attribution', () => ({ getCheckoutStart: vi.fn(async () => null), savePurchase: vi.fn(async () => undefined) }));
vi.mock('@/lib/mindy/affiliate-commissions', () => ({ recordAffiliateFromStripePayment: vi.fn(async () => null) }));
vi.mock('@/lib/send-email', () => ({
  sendEmail: vi.fn(async () => ({ id: 'em_1' })),
  sendMarketIntelligenceWelcomeEmail: vi.fn(async () => undefined),
  sendProTrialWelcomeEmail: vi.fn(async () => undefined),
  sendMindyFHCBonusEmail: vi.fn(async () => undefined),
}));
vi.mock('@/lib/onboarding/ensure-notification-settings', () => ({
  ensureNotificationSettings: vi.fn(async () => ({ outcome: 'exists' })),
  grantPaidBriefingClassification: vi.fn(async () => ({ outcome: 'updated' })),
}));
vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = { constructEvent: (body: string) => JSON.parse(body) };
    customers = {
      retrieve: async () => ({ id: 'cus_1', email: 'trial.buyer@example.com', name: 'Test Buyer', deleted: false }),
      list: () => ({
        then: (res: (v: unknown) => unknown) => Promise.resolve(res({ data: [] })),
        async *[Symbol.asyncIterator]() {},
      }),
    };
    checkout = { sessions: { listLineItems: async () => ({ data: [{ price: { id: 'price_pro_mo' }, description: 'Mindy Pro' }] }) } };
    subscriptions = {
      retrieve: async () => h.retrievedSub,
      list: () => ({ async *[Symbol.asyncIterator]() {} }),
    };
  }
  return { default: FakeStripe };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, eq: chain, is: chain, in: chain, order: chain, limit: chain,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: async (row: unknown) => ({ data: row, error: null }),
        upsert: async (row: unknown) => ({ data: row, error: null }),
        update: () => ({ eq: async () => ({ error: null }) }),
        then: (res: (v: unknown) => unknown) =>
          res({ data: table === 'purchases' && h.purchaseExists ? [{ id: 'p_1' }] : [], error: null }),
      });
      return q;
    },
  }),
}));

const appSub = (overrides: Record<string, unknown> = {}) => ({
  id: 'sub_trial_1',
  status: 'trialing',
  customer: 'cus_1',
  trial_start: 1798790400,
  trial_end: 1800000000,
  created: 1798790400,
  metadata: { tier: 'briefings_monthly' },
  items: { data: [{ price: { id: 'price_pro_mo', product: MINDY_APP_PRODUCT, unit_amount: 14900, recurring: { interval: 'month' } }, quantity: 1 }] },
  ...overrides,
});

let eventSeq = 0;
async function checkoutCompleted(eventExtra: Record<string, unknown> = {}) {
  const { POST } = await import('./route');
  return POST(new NextRequest('https://getmindy.ai/api/stripe-webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 't=1,v1=sig' },
    body: JSON.stringify({
      id: `evt_checkout_trial_${++eventSeq}`, type: 'checkout.session.completed', created: 1798790400,
      ...eventExtra,
      data: { object: {
        id: 'cs_trial_1', mode: 'subscription', amount_total: 0, customer: 'cus_1', subscription: 'sub_trial_1',
        customer_details: { email: 'Trial.Buyer@Example.com', name: 'Test Buyer' },
        metadata: { tier: 'briefings_monthly' },
      } },
    }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.retrievedSub = appSub();
  h.purchaseExists = false;
  process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service_role_fake';
});

describe('stripe-webhook (active handler): trial_started', () => {
  it('a Mindy Pro trial checkout records one trial_started for its subscription', async () => {
    const res = await checkoutCompleted();
    expect(res.status).toBe(200);
    expect(h.recordTrialStarted).toHaveBeenCalledTimes(1);
    expect(h.recordTrialStarted.mock.calls[0][0]).toMatchObject({
      email: 'Trial.Buyer@Example.com',
      subscriptionId: 'sub_trial_1',
      customerId: 'cus_1',
      trialStart: 1798790400,
      trialEnd: 1800000000,
      source: 'stripe_checkout',
    });
  });

  it('a Stripe redelivery of an already-processed session still reaches the idempotent recorder', async () => {
    h.purchaseExists = true;
    const res = await checkoutCompleted();
    expect((await res.json()).duplicate).toBe(true);
    expect(h.recordTrialStarted).toHaveBeenCalledTimes(1);
  });

  it('a paid (active, no trial) subscription records nothing', async () => {
    h.retrievedSub = appSub({ status: 'active', trial_start: null, trial_end: null });
    await checkoutCompleted();
    expect(h.recordTrialStarted).not.toHaveBeenCalled();
  });

  it('a trialing subscription that is not the Mindy app records nothing', async () => {
    h.retrievedSub = appSub({ items: { data: [{ price: { id: 'price_other', product: 'prod_other', unit_amount: 9900 }, quantity: 1 }] } });
    await checkoutCompleted();
    expect(h.recordTrialStarted).not.toHaveBeenCalled();
  });

  it('a test-mode checkout (livemode: false) records nothing', async () => {
    const res = await checkoutCompleted({ livemode: false });
    expect(res.status).toBe(200);
    expect(h.recordTrialStarted).not.toHaveBeenCalled();
  });

  it('a recorder failure never changes the webhook response', async () => {
    h.recordTrialStarted.mockRejectedValueOnce(new Error('db down') as never);
    const res = await checkoutCompleted();
    expect(res.status).toBe(200);
  });
});
