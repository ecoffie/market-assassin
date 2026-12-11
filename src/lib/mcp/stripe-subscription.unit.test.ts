import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./credits', () => ({ applyCreditOnce: vi.fn() }));
vi.mock('./credit-emails', () => ({ sendCreditReceiptEmail: vi.fn() }));
// Pooled team credits: keep the pure helpers real, stub the pool lookups/writes.
vi.mock('./team-pools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./team-pools')>()),
  findPooledOrgBySubscription: vi.fn().mockResolvedValue(null),
  replenishPool: vi.fn(),
}));
// Stub the Stripe client so the customer-email fallback is testable offline.
const retrieve = vi.fn();
vi.mock('@/lib/stripe', () => ({ getStripe: () => ({ customers: { retrieve } }) }));

import { handleMcpSubscriptionInvoice } from './stripe-subscription';
import * as credits from './credits';
import * as pools from './team-pools';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const m = (fn: unknown) => fn as any;

// Real price ids from SUBSCRIPTION_PLANS (packages.ts). GOS #015 ladder: Entry $99/500,
// Mid $249/1,500, Agency $999/8,000 — MONTHLY ONLY (annual deferred). The old $59 Starter
// + $19 Plus subs were archived 2026-07-19.
const ENTRY_MONTHLY = 'price_1TuxApK5zyiZ50PB8iMg8WqG';
const MID_MONTHLY = 'price_1TuxApK5zyiZ50PBPV40eCvG';
const ENTRY_CR = 500;
const MID_CR = 3000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const invoice = (over: any) => ({
  id: 'in_1',
  billing_reason: 'subscription_create',
  customer_email: 'buyer@x.com',
  lines: { data: [{ price: { id: ENTRY_MONTHLY } }] },
  ...over,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}) as any;

beforeEach(() => {
  vi.clearAllMocks();
  m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: ENTRY_CR });
});

describe('handleMcpSubscriptionInvoice', () => {
  it('grants a month of Entry credits on the monthly invoice, keyed by invoice id', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({}));
    expect(r).toMatchObject({ handled: true, applied: true, credits: ENTRY_CR, email: 'buyer@x.com', plan: 'entry', interval: 'month' });
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_1', 'buyer@x.com', ENTRY_CR, 'mcp_sub_monthly');
  });

  it('grants the correct allowance for a different tier (Mid = 3,000)', async () => {
    m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: MID_CR });
    const r = await handleMcpSubscriptionInvoice(invoice({ lines: { data: [{ price: { id: MID_MONTHLY } }] } }));
    expect(r).toMatchObject({ handled: true, credits: MID_CR, plan: 'mid', interval: 'month' });
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_1', 'buyer@x.com', MID_CR, 'mcp_sub_monthly');
  });

  it('grants again on renewal (subscription_cycle) — fresh invoice id, fresh credits', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({ id: 'in_2', billing_reason: 'subscription_cycle' }));
    expect(r).toMatchObject({ handled: true, plan: 'entry', interval: 'month' });
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_2', 'buyer@x.com', ENTRY_CR, 'mcp_sub_monthly');
  });

  it('falls back to price metadata plan+interval when the price id is unrecognized', async () => {
    m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: ENTRY_CR });
    const r = await handleMcpSubscriptionInvoice(invoice({
      lines: { data: [{ price: { id: 'price_unknown', metadata: { plan: 'entry', interval: 'month' } } }] },
    }));
    expect(r).toMatchObject({ handled: true, plan: 'entry', interval: 'month', credits: ENTRY_CR });
  });

  it('ignores non-subscription invoices (billing_reason=manual) — nothing granted', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({ billing_reason: 'manual' }));
    expect(r.handled).toBe(false);
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('ignores a subscription invoice whose lines map to no MCP plan (incl. the retired Starter/Plus prices)', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({ lines: { data: [{ price: { id: 'price_other_product' } }] } }));
    expect(r.handled).toBe(false);
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('retrieves the customer email when the invoice omits it', async () => {
    retrieve.mockResolvedValue({ email: 'FromCustomer@X.com' });
    await handleMcpSubscriptionInvoice(invoice({ customer_email: null, customer: 'cus_1' }));
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_1', 'fromcustomer@x.com', ENTRY_CR, 'mcp_sub_monthly');
  });

  it('errors cleanly (grants nothing) when no email can be resolved', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({ customer_email: null, customer: null }));
    expect(r).toMatchObject({ handled: true, plan: 'entry', error: 'no_email' });
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });
});

describe('handleMcpSubscriptionInvoice — pooled (multi-seat) subscriptions', () => {
  const pooledOrg = { orgId: 'o1', name: 'Acme', poolId: 'p1', seatLimit: 2, monthlyCredits: 3500, planKey: 'growth', subscriptionId: 'sub_growth' };

  it('funds the POOL monthly and never grants the buyer personally', async () => {
    m(pools.findPooledOrgBySubscription).mockResolvedValueOnce(pooledOrg);
    m(pools.replenishPool).mockResolvedValueOnce({ applied: true, granted: 3500, newBalance: 3500 });
    const r = await handleMcpSubscriptionInvoice(invoice({ parent: { subscription_details: { subscription: 'sub_growth' } } }));
    expect(r).toMatchObject({ handled: true, applied: true, credits: 3500 });
    expect(pools.replenishPool).toHaveBeenCalledWith(pooledOrg);
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('a pool lookup failure grants NOTHING personally (the cron self-heals) — no double allowance', async () => {
    m(pools.findPooledOrgBySubscription).mockRejectedValueOnce(new Error('connection reset'));
    const r = await handleMcpSubscriptionInvoice(invoice({ parent: { subscription_details: { subscription: 'sub_growth' } } }));
    expect(r).toMatchObject({ handled: true, error: 'pool_grant_failed' });
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('before the migration is applied (legacy schema) the personal grant is unchanged', async () => {
    m(pools.findPooledOrgBySubscription).mockRejectedValueOnce(new Error('column organizations.seat_limit does not exist'));
    const r = await handleMcpSubscriptionInvoice(invoice({ parent: { subscription_details: { subscription: 'sub_growth' } } }));
    expect(r).toMatchObject({ handled: true, applied: true, credits: ENTRY_CR });
    expect(credits.applyCreditOnce).toHaveBeenCalledTimes(1);
  });
});

describe('credit add-on bought with a Pro trial (2026-11-23)', () => {
  it('the $0 trial invoice grants no add-on credits', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({
      lines: { data: [{ amount: 0, price: { id: 'price_pro', unit_amount: 14900 } }, { amount: 0, price: { id: MID_MONTHLY } }] },
    }));
    expect(r).toEqual({ handled: false });
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('the first paid invoice after the trial grants the add-on credits', async () => {
    m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: MID_CR });
    const r = await handleMcpSubscriptionInvoice(invoice({
      billing_reason: 'subscription_cycle',
      lines: { data: [{ amount: 14900, price: { id: 'price_pro', unit_amount: 14900 } }, { amount: 24900, price: { id: MID_MONTHLY } }] },
    }));
    expect(r).toMatchObject({ handled: true, credits: MID_CR, plan: 'mid' });
  });

  it('ending a Pro + add-on trial early ("Upgrade now" → subscription_update) grants the monthly add-on credits', async () => {
    m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: MID_CR });
    const r = await handleMcpSubscriptionInvoice(invoice({
      id: 'in_early_mo',
      billing_reason: 'subscription_update',
      amount_paid: 39800,
      lines: {
        data: [
          { amount: 14900, proration: false, price: { id: 'price_pro', unit_amount: 14900 } },
          { amount: 24900, proration: false, price: { id: MID_MONTHLY, unit_amount: 24900 } },
        ],
      },
    }));
    expect(r).toMatchObject({ handled: true, applied: true, credits: MID_CR, plan: 'mid', interval: 'month' });
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_early_mo', 'buyer@x.com', MID_CR, 'mcp_sub_monthly');
  });

  it('ending an ANNUAL Pro + Growth add-on trial early grants the 12x annual add-on credits', async () => {
    const { addonById } = await import('@/lib/billing/pro-credit-addons');
    const growth = addonById('growth')!;
    const GROWTH_ANNUAL_CR = growth.credits * 12;
    m(credits.applyCreditOnce).mockResolvedValue({ applied: true, newBalance: GROWTH_ANNUAL_CR });
    const r = await handleMcpSubscriptionInvoice(invoice({
      id: 'in_early_yr',
      billing_reason: 'subscription_update',
      amount_paid: 548000,
      lines: {
        data: [
          { amount: 149000, proration: false, price: { id: 'price_pro_yr', unit_amount: 149000 } },
          { amount: 399000, proration: false, price: { id: growth.annualPriceId, unit_amount: 399000 } },
        ],
      },
    }));
    expect(r).toMatchObject({ handled: true, applied: true, credits: GROWTH_ANNUAL_CR, plan: 'growth', interval: 'year' });
    expect(credits.applyCreditOnce).toHaveBeenCalledWith('in_early_yr', 'buyer@x.com', GROWTH_ANNUAL_CR, 'mcp_sub_annual');
  });

  it('a proration subscription_update invoice grants nothing (never grants a full period for a mid-cycle proration)', async () => {
    const r1 = await handleMcpSubscriptionInvoice(invoice({
      id: 'in_pror_1',
      billing_reason: 'subscription_update',
      amount_paid: 1500,
      lines: { data: [{ amount: 1500, proration: true, price: { id: MID_MONTHLY } }] },
    }));
    expect(r1).toEqual({ handled: false });
    const r2 = await handleMcpSubscriptionInvoice(invoice({
      id: 'in_pror_2',
      billing_reason: 'subscription_update',
      amount_paid: 1500,
      lines: { data: [{ amount: 1500, parent: { subscription_item_details: { proration: true } }, price: { id: MID_MONTHLY } }] },
    }));
    expect(r2).toEqual({ handled: false });
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });

  it('a $0 subscription_update invoice grants nothing', async () => {
    const r = await handleMcpSubscriptionInvoice(invoice({
      id: 'in_zero_upd',
      billing_reason: 'subscription_update',
      amount_paid: 0,
      lines: { data: [{ amount: 0, proration: false, price: { id: MID_MONTHLY } }] },
    }));
    expect(r).toEqual({ handled: false });
    expect(credits.applyCreditOnce).not.toHaveBeenCalled();
  });
});

