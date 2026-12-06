/**
 * GET /api/app/billing — verifies the /app billing summary sums every item on a
 * Pro + credit add-on subscription and reads the Pro/Team item even when listed second.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  subs: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: vi.fn(async (_req: unknown, email: string) => ({ authenticated: true, email })),
}));
vi.mock('@/lib/mindy/linked-emails', () => ({
  getLinkedEmails: vi.fn(async (email: string) => [email]),
}));
vi.mock('@/lib/stripe/resolve-customer', () => ({
  MANAGEABLE_SUB_STATUSES: ['active', 'trialing', 'past_due', 'unpaid', 'paused'],
  resolvePreferredLinkedCustomer: vi.fn(async () => ({
    customer: { id: 'cus_1', email: 'pro@example.com' },
    resolvedVia: 'pro@example.com',
  })),
  listCustomerSubscriptions: vi.fn(async () => h.subs),
}));
vi.mock('stripe', () => {
  class FakeStripe {
    subscriptions = {
      list: async () => ({ data: h.subs }),
    };
    products = {
      retrieve: async (id: string) => ({ id, name: id === 'prod_pro' ? 'Mindy Ai' : 'Credits Add-on', deleted: false }),
    };
  }
  return { default: FakeStripe };
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
  h.subs = [
    {
      id: 'sub_pro_growth',
      status: 'active',
      cancel_at_period_end: false,
      items: {
        data: [
          {
            price: { id: 'price_growth_mo', unit_amount: 39900, currency: 'usd', recurring: { interval: 'month' }, product: 'prod_addon' },
            quantity: 1,
            current_period_end: 1800000000,
          },
          {
            price: { id: 'price_pro_mo', unit_amount: 14900, currency: 'usd', recurring: { interval: 'month' }, product: 'prod_pro' },
            quantity: 1,
            current_period_end: 1800000000,
          },
        ],
      },
    },
  ];
});

describe('GET /api/app/billing — Pro + credit add-on summary', () => {
  it('shows the combined recurring total ($548) and Pro plan label + extra credits', async () => {
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('https://getmindy.ai/api/app/billing?email=pro@example.com'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subscription).toMatchObject({
      id: 'sub_pro_growth',
      planName: 'Mindy Ai + extra credits',
      amount: 548,
      interval: 'month',
      currency: 'USD',
    });
  });

  it('returns amount: null when any item has an unknown unit_amount', async () => {
    h.subs = [
      {
        id: 'sub_partial',
        status: 'active',
        cancel_at_period_end: false,
        items: {
          data: [
            { price: { id: 'price_pro_mo', unit_amount: 14900, currency: 'usd', recurring: { interval: 'month' }, product: 'prod_pro' }, quantity: 1 },
            { price: { id: 'price_unknown', unit_amount: null, currency: 'usd', recurring: { interval: 'month' }, product: 'prod_addon' }, quantity: 1 },
          ],
        },
      },
    ];
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('https://getmindy.ai/api/app/billing?email=pro@example.com'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.subscription.amount).toBeNull();
  });
});
