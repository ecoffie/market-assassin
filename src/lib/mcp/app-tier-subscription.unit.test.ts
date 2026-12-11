/**
 * The Pro renewal invoice must apply the same "Team supersedes Pro" rule as the monthly
 * run, or an Oct 10 renewal would grant what the Oct 1 run withheld.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const apply = vi.hoisted(() => vi.fn(async () => ({ applied: true, newBalance: 1500 })));
const decision = vi.hoisted(() => ({ next: { grant: true } as Record<string, unknown> }));
vi.mock('./credits', () => ({ applyCreditOnce: apply }));
vi.mock('./pro-allowance', () => ({ proAllowanceDecision: async () => decision.next }));
vi.mock('./team-pools', () => ({
  findPooledOrgBySubscription: vi.fn(), provisionPooledOrg: vi.fn(), replenishPool: vi.fn(),
  isPoolSchemaMissing: () => false, subscriptionIdFromInvoice: () => 'sub_pro',
}));
vi.mock('@/lib/stripe', () => ({ getStripe: vi.fn() }));

import { grantMembershipProAllowance, handleAppTierSubscriptionInvoice, handleMembershipProInvoice } from './app-tier-subscription';
import { PRO_MONTHLY_CREDITS } from './packages';

const proInvoice = {
  id: 'in_1', billing_reason: 'subscription_cycle', customer_email: 'MG@x.com', amount_paid: 14900,
  lines: { data: [{ price: { unit_amount: 14900 } }] },
} as never;

beforeEach(() => { apply.mockClear(); });

describe('Pro invoice allowance', () => {
  it('a personal payer gets the Pro allowance on the shared monthly key', async () => {
    decision.next = { grant: true };
    const r = await handleAppTierSubscriptionInvoice(proInvoice);
    expect(r).toMatchObject({ handled: true, applied: true, tier: 'pro' });
    const month = new Date().toISOString().slice(0, 7);
    expect(apply).toHaveBeenCalledWith(`pro:mg@x.com:${month}`, 'mg@x.com', PRO_MONTHLY_CREDITS, 'app_tier_pro');
  });

  it('a pooled team member gets NO Pro allowance (Team supersedes Pro)', async () => {
    decision.next = { grant: false, reason: 'team_pool_supersedes_pro', orgId: 'o1', detail: 'billed to team pool p1' };
    const r = await handleAppTierSubscriptionInvoice(proInvoice);
    expect(r).toMatchObject({ handled: true, applied: false, credits: 0, skipped: 'team_pool_supersedes_pro' });
    expect(apply).not.toHaveBeenCalled();
  });

  it('an unresolved billing context grants nothing (the daily run retries)', async () => {
    decision.next = { grant: false, reason: 'payer_unresolved', orgId: null, detail: 'x' };
    expect(await handleAppTierSubscriptionInvoice(proInvoice)).toMatchObject({ skipped: 'payer_unresolved' });
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('Pro + credit add-on (two-line invoice, 2026-11-23)', () => {
  it('reads the Pro line even when it is not first, and never the invoice total', async () => {
    decision.next = { grant: true };
    const inv = {
      id: 'in_2', billing_reason: 'subscription_cycle', customer_email: 'mg@x.com', amount_paid: 54800,
      lines: { data: [{ price: { unit_amount: 39900 } }, { price: { unit_amount: 14900 } }] },
    } as never;
    expect(await handleAppTierSubscriptionInvoice(inv)).toMatchObject({ handled: true, tier: 'pro' });
  });

  it('a two-line invoice with no Pro/Team line is not an app-tier invoice (total is not used)', async () => {
    const inv = {
      id: 'in_3', billing_reason: 'subscription_cycle', customer_email: 'mg@x.com', amount_paid: 14900,
      lines: { data: [{ price: { unit_amount: 9900 } }, { price: { unit_amount: 5000 } }] },
    } as never;
    expect(await handleAppTierSubscriptionInvoice(inv)).toEqual({ handled: false });
  });
});

describe('$99 Pro Member plan allowance (owner 2026-12-04: full Pro, like a $149 subscriber)', () => {
  // A ledger that behaves like applyCreditOnce: the first claim of a key applies, every later one is a no-op.
  function ledger() {
    const claimed = new Set<string>();
    apply.mockImplementation((async (key: string) => {
      const applied = !claimed.has(key);
      claimed.add(key);
      return { applied, newBalance: 1500 };
    }) as never);
    return claimed;
  }
  const memberInvoice = (id: string, billing_reason = 'subscription_cycle') => ({ id, billing_reason }) as never;

  beforeEach(() => { decision.next = { grant: true }; vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-04T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); apply.mockReset(); apply.mockImplementation(async () => ({ applied: true, newBalance: 1500 })); });

  it('grants PRO_MONTHLY_CREDITS on the SAME key and reason as a $149 Pro invoice', async () => {
    ledger();
    const r = await handleMembershipProInvoice(memberInvoice('in_m1', 'subscription_create'), 'Member@X.com');
    expect(r).toMatchObject({ handled: true, applied: true, tier: 'pro', credits: PRO_MONTHLY_CREDITS });
    expect(apply).toHaveBeenCalledWith('pro:member@x.com:2026-12', 'member@x.com', PRO_MONTHLY_CREDITS, 'app_tier_pro');
  });

  it('a renewal or replayed invoice in the same month does not double-grant; the next month grants again', async () => {
    const claimed = ledger();
    expect((await handleMembershipProInvoice(memberInvoice('in_m1'), 'm@x.com')).applied).toBe(true);
    expect((await handleMembershipProInvoice(memberInvoice('in_m1'), 'm@x.com')).applied).toBe(false); // replay
    expect((await handleMembershipProInvoice(memberInvoice('in_m2'), 'm@x.com')).applied).toBe(false); // same month
    // A $149 Pro invoice (or the daily cron) in the same month shares the key: no stacking either way.
    expect((await handleAppTierSubscriptionInvoice({ ...(proInvoice as object), customer_email: 'm@x.com' } as never)).applied).toBe(false);
    vi.setSystemTime(new Date('2027-01-04T12:00:00Z'));
    expect((await handleMembershipProInvoice(memberInvoice('in_m3'), 'm@x.com')).applied).toBe(true);
    expect([...claimed]).toEqual(['pro:m@x.com:2026-12', 'pro:m@x.com:2027-01']);
  });

  it('only a create / cycle invoice grants, exactly as for $149 Pro', async () => {
    ledger();
    for (const reason of ['subscription_update', 'manual', 'subscription_threshold']) {
      expect(await handleMembershipProInvoice(memberInvoice('in_x', reason), 'm@x.com')).toEqual({ handled: false });
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it('Team supersedes Pro for a member too', async () => {
    ledger();
    decision.next = { grant: false, reason: 'team_pool_supersedes_pro', orgId: 'o1', detail: 'pool' };
    expect(await handleMembershipProInvoice(memberInvoice('in_m1'), 'm@x.com')).toMatchObject({ applied: false, skipped: 'team_pool_supersedes_pro' });
    expect(apply).not.toHaveBeenCalled();
  });

  it('the backfill entry point uses the same monthly key', async () => {
    ledger();
    await grantMembershipProAllowance('M@x.com', 'catch-up');
    expect(apply).toHaveBeenCalledWith('pro:m@x.com:2026-12', 'm@x.com', PRO_MONTHLY_CREDITS, 'app_tier_pro');
  });
});
