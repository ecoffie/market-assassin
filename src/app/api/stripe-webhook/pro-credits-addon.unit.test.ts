/**
 * Stripe webhook coverage for Pro + credit add-on subscriptions:
 *   1. customer.subscription.trial_will_end quotes the FULL combined charge ($548/mo, $5,480/yr)
 *      instead of reading items.data[0] ($149) and skips cleanly if any item has unknown unit_amount.
 *   2. checkout.session.completed for an API-created Pro + add-on session (metadata.tier =
 *      briefings_monthly / briefings_annual, $0 trial checkout, two line items) grants Pro
 *      (user_profiles.access_briefings + KV briefings:<email>).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  sendTrialReminderEmail: vi.fn(async () => 'sent' as const),
  grantBriefingsAccess: vi.fn(async () => true),
  profileWrites: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  customerEmail: 'trial.buyer@example.com',
  listLineItemsData: [] as Array<{ price?: { id?: string }; description?: string }>,
  retrievedSub: null as Record<string, unknown> | null,
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async () => null),
    set: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
  },
}));
vi.mock('@/lib/briefings/access', () => ({
  grantBriefingsAccess: h.grantBriefingsAccess,
  revokeBriefingsAccessBothSides: vi.fn(async () => ({ ok: true, wroteKv: true, wroteProfile: true, failures: [] })),
}));
vi.mock('@/lib/billing/trial-reminder-email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/trial-reminder-email')>()),
  sendTrialReminderEmail: h.sendTrialReminderEmail,
}));
vi.mock('@/lib/billing/trial-onboarding-emails', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/trial-onboarding-emails')>()),
  readTrialFound: vi.fn(async () => null),
  sendTrialStepEmail: vi.fn(async () => 'sent'),
}));
vi.mock('@/lib/access/grant-audit', () => ({
  recordAccessGrant: vi.fn(async (e: Record<string, unknown>) => { h.audits.push(e); }),
}));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/stripe/subscription-mirror', () => ({ mirrorSubscription: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/mcp/credits', () => ({
  handleMcpCreditTopup: vi.fn(async () => ({ handled: false })),
  applyCreditOnce: vi.fn(async () => ({ applied: true, newBalance: 1500 })),
}));
vi.mock('@/lib/mcp/autorecharge', () => ({
  handleAutoRechargeSetup: vi.fn(async () => false),
  clearPendingAutorechargeAttempt: vi.fn(async () => undefined),
}));
vi.mock('@/lib/purchase-attribution', () => ({
  getCheckoutStart: vi.fn(async () => null),
  savePurchase: vi.fn(async () => undefined),
}));
vi.mock('@/lib/mindy/affiliate-commissions', () => ({
  recordAffiliateFromStripePayment: vi.fn(async () => null),
}));
vi.mock('@/lib/send-email', () => ({
  sendEmail: vi.fn(async () => ({ id: 'em_1' })),
  sendMarketIntelligenceWelcomeEmail: vi.fn(async () => undefined),
  sendProTrialWelcomeEmail: vi.fn(async () => undefined),
  sendMindyFHCBonusEmail: vi.fn(async () => undefined),
}));
vi.mock('@/lib/billing/duplicate-trial', () => ({
  detectDuplicateTrial: vi.fn(async () => ({ action: 'ok' })),
  withCheckTimeout: <T,>(p: Promise<T>) => p,
}));
vi.mock('@/lib/email/ensure-notification-settings', () => ({
  ensureNotificationSettings: vi.fn(async () => ({ outcome: 'exists' })),
  grantPaidBriefingClassification: vi.fn(async () => ({ outcome: 'updated' })),
}));
vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = { constructEvent: (body: string) => JSON.parse(body) };
    customers = {
      retrieve: async () => ({ id: 'cus_1', email: h.customerEmail, name: 'Test Buyer', deleted: false }),
      list: async () => ({ data: [{ id: 'cus_1', email: h.customerEmail }] }),
    };
    checkout = {
      sessions: {
        listLineItems: async () => ({ data: h.listLineItemsData }),
      },
    };
    subscriptions = {
      retrieve: async () => h.retrievedSub ?? {
        id: 'sub_pro_addon',
        status: 'trialing',
        trial_end: 1800000000,
        metadata: { tier: 'briefings_monthly', pro_addon: 'mid' },
        items: { data: [{ price: { id: 'price_pro', unit_amount: 14900, recurring: { interval: 'month' } }, quantity: 1 }] },
      },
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
        select: chain,
        eq: chain,
        is: chain,
        order: chain,
        limit: chain,
        maybeSingle: async () => ({ data: table === 'user_profiles' ? { email: h.customerEmail } : null, error: null }),
        insert: async (row: Record<string, unknown>) => {
          if (table === 'user_profiles') h.profileWrites.push(row);
          return { data: row, error: null };
        },
        upsert: async (row: Record<string, unknown>) => {
          if (table === 'user_profiles') h.profileWrites.push(row);
          return { data: row, error: null };
        },
        update: (row: Record<string, unknown>) => {
          if (table === 'user_profiles') h.profileWrites.push(row);
          return { eq: async () => ({ error: null }) };
        },
        then: (res: (v: unknown) => unknown) => res({ data: [], error: null }),
      });
      return q;
    },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.profileWrites = [];
  h.audits = [];
  h.customerEmail = 'trial.buyer@example.com';
  h.listLineItemsData = [];
  h.retrievedSub = null;
  process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service_role_fake';
});

async function postEvent(event: Record<string, unknown>) {
  const { POST } = await import('./route');
  const req = new NextRequest('https://getmindy.ai/api/stripe-webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 't=1,v1=sig' },
    body: JSON.stringify(event),
  });
  return POST(req);
}

describe('stripe-webhook: Pro + credit add-on', () => {
  it('trial_will_end quotes the FULL combined charge ($548/mo), not only items[0] ($149)', async () => {
    const res = await postEvent({
      id: 'evt_trial_end_1',
      type: 'customer.subscription.trial_will_end',
      data: {
        object: {
          id: 'sub_pro_growth',
          status: 'trialing',
          customer: 'cus_1',
          trial_start: 1798790400,
          trial_end: 1800000000,
          metadata: { tier: 'briefings_monthly', pro_addon: 'growth' },
          items: {
            data: [
              { price: { id: 'price_pro_mo', unit_amount: 14900, recurring: { interval: 'month' } }, quantity: 1 },
              { price: { id: 'price_growth_mo', unit_amount: 39900, recurring: { interval: 'month' } }, quantity: 1 },
            ],
          },
        },
      },
    });

    expect(res.status).toBe(200);
    expect(h.sendTrialReminderEmail).toHaveBeenCalledWith('sub_pro_growth', expect.objectContaining({
      email: 'trial.buyer@example.com',
      planLabel: 'Mindy Pro',
      amountUsd: 548,
      interval: 'month',
      trialEnd: new Date(1800000000 * 1000),
    }));
  });

  it('trial_will_end skips cleanly when ANY item has a missing unit_amount (never quotes partial $149)', async () => {
    const res = await postEvent({
      id: 'evt_trial_end_missing',
      type: 'customer.subscription.trial_will_end',
      data: {
        object: {
          id: 'sub_pro_unknown',
          status: 'trialing',
          customer: 'cus_1',
          trial_start: 1798790400,
          trial_end: 1800000000,
          metadata: { tier: 'briefings_monthly', pro_addon: 'growth' },
          items: {
            data: [
              { price: { id: 'price_pro_mo', unit_amount: 14900, recurring: { interval: 'month' } }, quantity: 1 },
              { price: { id: 'price_unknown', unit_amount: null, recurring: { interval: 'month' } }, quantity: 1 },
            ],
          },
        },
      },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ action: 'trial_reminder_missing_data' });
    expect(h.sendTrialReminderEmail).not.toHaveBeenCalled();
  });

  it('checkout.session.completed grants Pro from metadata.tier for an API-created Pro + add-on trial session', async () => {
    h.listLineItemsData = [
      { price: { id: 'price_pro_mo' }, description: 'Mindy Pro' },
      { price: { id: 'price_1TuxApK5zyiZ50PBPV40eCvG' }, description: 'Mid — 3,000 credits' },
    ];
    const res = await postEvent({
      id: 'evt_checkout_pro_addon',
      type: 'checkout.session.completed',
      created: 1798790400,
      data: {
        object: {
          id: 'cs_pro_addon_1',
          mode: 'subscription',
          amount_total: 0,
          customer: 'cus_1',
          subscription: 'sub_pro_addon',
          customer_details: { email: 'trial.buyer@example.com', name: 'Test Buyer' },
          metadata: { tier: 'briefings_monthly', pro_addon: 'mid', source: 'pricing_pro_card' },
        },
      },
    });

    expect(res.status).toBe(200);
    expect(h.profileWrites.some((w) => w.access_briefings === true)).toBe(true);
    expect(h.grantBriefingsAccess).toHaveBeenCalledWith('trial.buyer@example.com');
  });

  it('checkout.session.completed for the in-app standalone add-on session grants no Pro access', async () => {
    h.listLineItemsData = [{ price: { id: 'price_1TuxApK5zyiZ50PBPV40eCvG' }, description: 'Mindy MCP Mid, 3,000 credits' }];
    const res = await postEvent({
      id: 'evt_checkout_standalone_addon',
      type: 'checkout.session.completed',
      created: 1798790400,
      data: {
        object: {
          id: 'cs_standalone_addon_1',
          mode: 'subscription',
          amount_total: 24900,
          customer: 'cus_1',
          subscription: 'sub_standalone_addon',
          customer_details: { email: 'trial.buyer@example.com', name: 'Test Buyer' },
          metadata: { pro_addon: 'mid', interval: 'month', source: 'billing_pro_addon' },
        },
      },
    });

    expect(res.status).toBe(200);
    expect(h.grantBriefingsAccess).not.toHaveBeenCalled();
    expect(h.profileWrites.some((w) => w.access_briefings === true)).toBe(false);
  });

  const standalone99 = (id: string, metadata: Record<string, string>) => ({
    id: `evt_${id}`,
    type: 'checkout.session.completed',
    created: 1798790400,
    data: {
      object: {
        id: `cs_${id}`,
        mode: 'subscription',
        amount_total: 9900,
        customer: 'cus_1',
        subscription: 'sub_standalone_entry',
        customer_details: { email: 'trial.buyer@example.com', name: 'Test Buyer' },
        metadata,
      },
    },
  });
  const wrote = (flag: string) => h.profileWrites.some((w) => w[flag] === true);

  it('a standalone $99/mo Entry add-on session grants neither access_briefings nor access_coach_addon', async () => {
    h.listLineItemsData = [{ price: { id: 'price_1TuxApK5zyiZ50PB8iMg8WqG' }, description: 'Mindy MCP Entry, 500 credits' }];
    const res = await postEvent(standalone99('entry_addon', { pro_addon: 'entry', interval: 'month', source: 'billing_pro_addon' }));
    expect(res.status).toBe(200);
    expect(wrote('access_coach_addon')).toBe(false);
    expect(wrote('access_briefings')).toBe(false);
    expect(h.grantBriefingsAccess).not.toHaveBeenCalled();
  });

  it('the Entry credit plan is never Coach Mode or a tier, even from a Payment Link with no metadata and Coach/Mindy AI wording', async () => {
    h.listLineItemsData = [{ price: { id: 'price_1TuxApK5zyiZ50PB8iMg8WqG' }, description: 'Mindy AI coach mode credits' }];
    const res = await postEvent(standalone99('entry_link', {}));
    expect(res.status).toBe(200);
    expect(wrote('access_coach_addon')).toBe(false);
    expect(wrote('access_briefings')).toBe(false);
    expect(h.grantBriefingsAccess).not.toHaveBeenCalled();
  });

  it('control: the real $99/mo Coach Mode add-on still sets access_coach_addon', async () => {
    h.listLineItemsData = [{ price: { id: 'price_coach_mode_99' }, description: 'Coach Mode add-on' }];
    const res = await postEvent(standalone99('coach_real', {}));
    expect(res.status).toBe(200);
    expect(wrote('access_coach_addon')).toBe(true);
  });
});
