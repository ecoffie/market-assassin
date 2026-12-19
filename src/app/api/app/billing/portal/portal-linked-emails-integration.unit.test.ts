/**
 * #2228 + #3122 integrated portal flow regression:
 * Exercises POST /api/app/billing/portal through the REAL getLinkedEmails() implementation
 * (not mocked) to prove:
 * 1. An underscore/wildcard owner email (sam_lee@example.com) cannot gain access to a
 *    foreign owner's (samxlee@example.com) linked billing email via explicit billedTo (403)
 *    or via default linked-email fanout.
 * 2. An explicitly authorized verified linked email (own-billing@example.com) succeeds.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

type LinkRow = { owner_email: string; linked_email: string; verified_at: string | null };

const state = vi.hoisted(() => ({
  linkRows: [] as LinkRow[],
  ilikeCalled: false,
  verifyUserOwnsEmail: vi.fn(),
  customersList: vi.fn(),
  subscriptionsList: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  portalSessionsCreate: vi.fn(),
}));

function likeMatches(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const preds: Array<(r: LinkRow) => boolean> = [];
      const exec = () => ({
        data: state.linkRows.filter((r) => preds.every((fn) => fn(r))),
        error: null,
      });
      const q = {
        select: () => q,
        limit: () => q,
        eq: (col: keyof LinkRow, val: string) => {
          preds.push((r) => r[col] === val);
          return q;
        },
        ilike: (col: keyof LinkRow, pat: string) => {
          state.ilikeCalled = true;
          preds.push((r) => typeof r[col] === 'string' && likeMatches(r[col] as string, pat));
          return q;
        },
        not: (col: keyof LinkRow, _op: string, val: null) => {
          preds.push((r) => r[col] !== val);
          return q;
        },
        then: (res: (v: unknown) => void) => res(exec()),
      };
      return q;
    },
  }),
}));

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: (...args: unknown[]) => state.verifyUserOwnsEmail(...args),
}));

vi.mock('stripe', () => ({
  default: class MockStripe {
    customers = { list: (...args: unknown[]) => state.customersList(...args) };
    subscriptions = {
      list: (...args: unknown[]) => state.subscriptionsList(...args),
      retrieve: (...args: unknown[]) => state.subscriptionsRetrieve(...args),
    };
    billingPortal = { sessions: { create: (...args: unknown[]) => state.portalSessionsCreate(...args) } };
  },
}));

import { POST as portalPOST } from './route';

describe('POST /api/app/billing/portal integrated with real getLinkedEmails (#2228 + #3122)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
    state.ilikeCalled = false;
    state.linkRows = [
      { owner_email: 'samxlee@example.com', linked_email: 'victim-billing@example.com', verified_at: '2026-01-15T00:00:00Z' },
      { owner_email: 'sam_lee@example.com', linked_email: 'own-billing@example.com', verified_at: '2026-01-15T00:00:00Z' },
    ];
    state.verifyUserOwnsEmail.mockImplementation(async (_req: unknown, email: string) => ({
      authenticated: true,
      email,
    }));
    const customersByEmail: Record<string, Array<{ id: string; created: number }>> = {
      'sam_lee@example.com': [{ id: 'cus_sam_paused', created: 100 }],
      'own-billing@example.com': [{ id: 'cus_own_trial', created: 150 }],
      'victim-billing@example.com': [{ id: 'cus_victim_active', created: 200 }],
    };
    const subsByCustomer: Record<string, Array<{ id: string; status: string }>> = {
      cus_sam_paused: [{ id: 'sub_paused', status: 'paused' }],
      cus_own_trial: [{ id: 'sub_trial', status: 'trialing' }],
      cus_victim_active: [{ id: 'sub_victim_active', status: 'active' }],
    };
    state.customersList.mockImplementation(async ({ email }: { email: string }) => ({
      data: customersByEmail[email] ?? [],
    }));
    state.subscriptionsList.mockImplementation(async ({ customer }: { customer: string }) => ({
      data: subsByCustomer[customer] ?? [],
      has_more: false,
    }));
    state.portalSessionsCreate.mockImplementation(async ({ customer }: { customer: string }) => ({
      url: `https://billing.stripe.com/session/${customer}`,
    }));
  });

  it('rejects a foreign billedTo address (even when owner contains SQL wildcard _) with 403', async () => {
    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'sam_lee@example.com', billedTo: 'victim-billing@example.com' }),
    });
    const res = await portalPOST(req);
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.success).toBe(false);
    expect(state.ilikeCalled).toBe(false);
    expect(state.portalSessionsCreate).not.toHaveBeenCalled();
  });

  it('default linked-email fanout never leaks wildcard-matched foreign owner plans and selects own trialing plan over paused primary', async () => {
    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'sam_lee@example.com' }),
    });
    const res = await portalPOST(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(state.ilikeCalled).toBe(false);
    expect(state.portalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_own_trial' }),
    );
  });

  it('allows explicit billedTo for the caller’s own verified linked email', async () => {
    const req = new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'sam_lee@example.com', billedTo: 'own-billing@example.com' }),
    });
    const res = await portalPOST(req);

    expect(res.status).toBe(200);
    expect(state.ilikeCalled).toBe(false);
    expect(state.portalSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_own_trial' }),
    );
  });

  it('a named past-due subscription opens the portal on the customer that owns it, not the preferred one', async () => {
    // Two customers share own-billing@example.com; the flagged plan sits on the SECOND.
    state.subscriptionsRetrieve.mockImplementation(async (id: string) => ({
      id, customer: id === 'sub_PastDue2nd' ? { id: 'cus_own_second', email: 'Own-Billing@example.com' } : { id: 'cus_victim_active', email: 'victim-billing@example.com' },
    }));
    const open = (subscriptionId: string) => portalPOST(new NextRequest('https://getmindy.ai/api/app/billing/portal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://getmindy.ai' },
      body: JSON.stringify({ email: 'sam_lee@example.com', billedTo: 'own-billing@example.com', subscriptionId }),
    }));

    expect((await open('sub_PastDue2nd')).status).toBe(200);
    expect(state.portalSessionsCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_own_second' }));

    state.portalSessionsCreate.mockClear();
    expect((await open('sub_VictimLive1')).status).toBe(403);
    expect(state.portalSessionsCreate).not.toHaveBeenCalled();
  });
});
