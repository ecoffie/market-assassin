import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockVerifyUserOwnsEmail = vi.fn();
const mockGetLinkedEmails = vi.fn();
const mockCustomersList = vi.fn();
const mockSubscriptionsList = vi.fn();
const mockPortalSessionsCreate = vi.fn();
const mockProductsRetrieve = vi.fn();

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: (...args: unknown[]) => mockVerifyUserOwnsEmail(...args),
}));

vi.mock('@/lib/mindy/linked-emails', () => ({
  getLinkedEmails: (...args: unknown[]) => mockGetLinkedEmails(...args),
}));

vi.mock('stripe', () => {
  return {
    default: class MockStripe {
      customers = { list: (...args: unknown[]) => mockCustomersList(...args) };
      subscriptions = { list: (...args: unknown[]) => mockSubscriptionsList(...args) };
      billingPortal = { sessions: { create: (...args: unknown[]) => mockPortalSessionsCreate(...args) } };
      products = { retrieve: (...args: unknown[]) => mockProductsRetrieve(...args) };
    },
  };
});

import { POST as portalPOST } from './portal/route';
import { GET as billingGET } from './route';

function setupStripeFixture(
  customersByEmail: Record<string, Array<{ id: string; created: number }>>,
  subsByCustomer: Record<string, Array<{ id: string; status: string; amount?: number; nickname?: string }>>,
) {
  mockCustomersList.mockImplementation(async ({ email }: { email: string }) => ({
    data: [...(customersByEmail[email] || [])].sort((a, b) => b.created - a.created),
  }));
  mockSubscriptionsList.mockImplementation(async ({ customer }: { customer: string }) => ({
    data: (subsByCustomer[customer] || []).map((s) => ({
      id: s.id,
      status: s.status,
      cancel_at_period_end: false,
      current_period_end: 1_800_000_000,
      items: {
        data: [
          {
            current_period_end: 1_800_000_000,
            price: {
              unit_amount: s.amount ?? 14900,
              currency: 'usd',
              nickname: s.nickname ?? 'Mindy Pro',
              recurring: { interval: 'month' },
              product: 'prod_mindy',
            },
          },
        ],
      },
    })),
    has_more: false,
  }));
  mockPortalSessionsCreate.mockImplementation(async ({ customer }: { customer: string }) => ({
    url: `https://billing.stripe.com/session/${customer}`,
  }));
  mockProductsRetrieve.mockResolvedValue({ id: 'prod_mindy', name: 'Mindy Pro', deleted: false });
}

describe('#2228 linked-email subscription ranking & foreign billedTo guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
    mockVerifyUserOwnsEmail.mockImplementation(async (_req: unknown, email: string) => ({
      authenticated: true,
      email,
    }));
  });

  it('POST /api/app/billing/portal prefers an active linked subscription over a paused primary subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_paused', created: 100 }],
        'linked@example.com': [{ id: 'cus_active', created: 200 }],
      },
      {
        cus_paused: [{ id: 'sub_paused', status: 'paused' }],
        cus_active: [{ id: 'sub_active', status: 'active' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'primary@example.com' }),
    });
    const res = await portalPOST(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mockPortalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_active' }),
    );
  });

  it('POST /api/app/billing/portal prefers a trialing linked subscription over an unpaid primary subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_unpaid', created: 100 }],
        'linked@example.com': [{ id: 'cus_trialing', created: 200 }],
      },
      {
        cus_unpaid: [{ id: 'sub_unpaid', status: 'unpaid' }],
        cus_trialing: [{ id: 'sub_trialing', status: 'trialing' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'primary@example.com' }),
    });
    const res = await portalPOST(req);

    expect(res.status).toBe(200);
    expect(mockPortalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_trialing' }),
    );
  });

  it('POST /api/app/billing/portal still selects a paused linked plan when no active/trialing plan exists', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_empty', created: 100 }],
        'linked@example.com': [{ id: 'cus_paused', created: 200 }],
      },
      {
        cus_empty: [],
        cus_paused: [{ id: 'sub_paused', status: 'paused' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'primary@example.com' }),
    });
    const res = await portalPOST(req);

    expect(res.status).toBe(200);
    expect(mockPortalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_paused' }),
    );
  });

  it('POST /api/app/billing/portal honors explicit authorized billedTo even when another linked email is active', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_paused', created: 100 }],
        'linked@example.com': [{ id: 'cus_active', created: 200 }],
      },
      {
        cus_paused: [{ id: 'sub_paused', status: 'paused' }],
        cus_active: [{ id: 'sub_active', status: 'active' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'primary@example.com', billedTo: 'primary@example.com' }),
    });
    const res = await portalPOST(req);

    expect(res.status).toBe(200);
    expect(mockPortalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_paused' }),
    );
  });

  it('POST /api/app/billing/portal rejects a foreign billedTo address with 403 and never creates a Stripe session', async () => {
    mockGetLinkedEmails.mockResolvedValue(['sam_lee@example.com']);
    setupStripeFixture(
      {
        'sam_lee@example.com': [{ id: 'cus_sam', created: 100 }],
        'victim@example.com': [{ id: 'cus_victim', created: 200 }],
      },
      {
        cus_sam: [{ id: 'sub_sam', status: 'paused' }],
        cus_victim: [{ id: 'sub_victim', status: 'active' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'sam_lee@example.com', billedTo: 'victim@example.com' }),
    });
    const res = await portalPOST(req);
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.success).toBe(false);
    expect(mockPortalSessionsCreate).not.toHaveBeenCalled();
  });

  it('GET /api/app/billing prefers an active linked subscription over a paused primary subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_paused', created: 100 }],
        'linked@example.com': [{ id: 'cus_active', created: 200 }],
      },
      {
        cus_paused: [{ id: 'sub_paused', status: 'paused' }],
        cus_active: [{ id: 'sub_active', status: 'active' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing?email=primary@example.com');
    const res = await billingGET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.customerId).toBe('cus_active');
    expect(json.resolvedVia).toBe('linked@example.com');
    expect(json.subscription?.status).toBe('active');
  });

  it('GET /api/app/billing prefers a trialing linked subscription over an unpaid primary subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_unpaid', created: 100 }],
        'linked@example.com': [{ id: 'cus_trialing', created: 200 }],
      },
      {
        cus_unpaid: [{ id: 'sub_unpaid', status: 'unpaid' }],
        cus_trialing: [{ id: 'sub_trialing', status: 'trialing' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing?email=primary@example.com');
    const res = await billingGET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.customerId).toBe('cus_trialing');
    expect(json.resolvedVia).toBe('linked@example.com');
    expect(json.subscription?.status).toBe('trialing');
  });

  it('both routes prefer an active linked subscription over a trialing primary subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_trialing', created: 100 }],
        'linked@example.com': [{ id: 'cus_active', created: 200 }],
      },
      {
        cus_trialing: [{ id: 'sub_trialing', status: 'trialing' }],
        cus_active: [{ id: 'sub_active', status: 'active' }],
      },
    );

    const portalReq = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'primary@example.com' }),
    });
    const portalRes = await portalPOST(portalReq);
    expect(portalRes.status).toBe(200);
    expect(mockPortalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_active' }),
    );

    const billingReq = new NextRequest('https://getmindy.ai/api/app/billing?email=primary@example.com');
    const billingRes = await billingGET(billingReq);
    const billingJson = await billingRes.json();
    expect(billingRes.status).toBe(200);
    expect(billingJson.customerId).toBe('cus_active');
    expect(billingJson.resolvedVia).toBe('linked@example.com');
    expect(billingJson.subscription?.status).toBe('active');
  });

  it('GET /api/app/billing still surfaces a past_due linked subscription when primary has no subscription', async () => {
    mockGetLinkedEmails.mockResolvedValue(['primary@example.com', 'linked@example.com']);
    setupStripeFixture(
      {
        'primary@example.com': [{ id: 'cus_empty', created: 100 }],
        'linked@example.com': [{ id: 'cus_past_due', created: 200 }],
      },
      {
        cus_empty: [],
        cus_past_due: [{ id: 'sub_past_due', status: 'past_due' }],
      },
    );

    const req = new NextRequest('https://getmindy.ai/api/app/billing?email=primary@example.com');
    const res = await billingGET(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.customerId).toBe('cus_past_due');
    expect(json.resolvedVia).toBe('linked@example.com');
    expect(json.subscription?.status).toBe('past_due');
  });
});
