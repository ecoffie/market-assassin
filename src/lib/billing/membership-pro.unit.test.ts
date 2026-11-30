import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { MINDY_APP_PRODUCT, endAppAccessIfNoOtherSource } from './app-subscription-end';
import { MEMBERSHIP_GRANT_ACTOR, planMembershipProEnd, planMembershipProGrant, type MembershipEndDeps } from './membership-pro';

const MEMBER = 'prod_TaiXlKb350EIQs';
const MEMBER_ALT = 'prod_TMUmxKTtooTx6C';
function sub(id: string, product: string, status = 'active'): Stripe.Subscription {
  return { id, status, metadata: {}, items: { data: [{ price: { id: `price_${id}`, product, unit_amount: 9900 } }] } } as unknown as Stripe.Subscription;
}
function deps(over: Partial<MembershipEndDeps> = {}): MembershipEndDeps {
  return {
    listSubscriptionsForEmail: vi.fn().mockResolvedValue([]),
    listPurchases: vi.fn().mockResolvedValue([]),
    isAdvocate: () => false,
    lastProGrantActor: vi.fn().mockResolvedValue({ actor: MEMBERSHIP_GRANT_ACTOR, action: 'grant' }),
    ...over,
  };
}

describe('planMembershipProGrant', () => {
  it('grants Pro on a paid membership invoice to someone without Pro', () => {
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, amountPaidCents: 9900, currentTier: 'free' })).toEqual({ action: 'grant' });
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, amountPaidCents: 9900, currentTier: null })).toEqual({ action: 'grant' });
  });
  it('leaves anyone who already has Pro or Team as they are', () => {
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, amountPaidCents: 9900, currentTier: 'pro' })).toEqual({ action: 'skip', reason: 'already_pro' });
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, amountPaidCents: 9900, currentTier: 'team' })).toEqual({ action: 'skip', reason: 'already_pro' });
  });
  it('skips non-membership, unpaid and no-email invoices', () => {
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: false, amountPaidCents: 9900, currentTier: 'free' }).action).toBe('skip');
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, amountPaidCents: 0, currentTier: 'free' }).action).toBe('skip');
    expect(planMembershipProGrant({ email: null, isMembership: true, amountPaidCents: 9900, currentTier: 'free' }).action).toBe('skip');
  });
});

describe('planMembershipProEnd', () => {
  it('revokes when the membership ended and this link made the last Pro grant', async () => {
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), deps())).toEqual({ action: 'revoke' });
  });
  it('does nothing while the membership is only past_due, or for other products', async () => {
    expect((await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'past_due'), deps())).action).toBe('not_applicable');
    expect((await planMembershipProEnd('m@x.com', sub('sub_a', MINDY_APP_PRODUCT, 'canceled'), deps())).action).toBe('not_applicable');
  });
  it('keeps Pro when a person granted it (comp, ambassador, staff)', async () => {
    const d = deps({ lastProGrantActor: vi.fn().mockResolvedValue({ actor: 'admin@command-center', action: 'grant' }) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), d)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
    const none = deps({ lastProGrantActor: vi.fn().mockResolvedValue(null) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), none)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
  });
  it('keeps Pro while another membership or a Mindy subscription is live', async () => {
    const other = deps({ listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_m2', MEMBER_ALT, 'active')]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), other)).toEqual({ action: 'kept', keep: 'other_live_subscription' });
    const app = deps({ listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_a', MINDY_APP_PRODUCT, 'trialing')]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), app)).toEqual({ action: 'kept', keep: 'other_live_subscription' });
  });
  it('keeps Pro for a lifetime purchase or an advocate', async () => {
    const life = deps({ listPurchases: vi.fn().mockResolvedValue([{ product_id: 'briefings_lifetime', product_name: null }]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), life)).toEqual({ action: 'kept', keep: 'lifetime_purchase' });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), deps({ isAdvocate: () => true }))).toEqual({ action: 'kept', keep: 'advocate' });
  });
  it('keeps Pro on any lookup error (fail safe)', async () => {
    const d = deps({ lastProGrantActor: vi.fn().mockRejectedValue(new Error('db down')) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), d)).toMatchObject({ action: 'kept', keep: 'check_failed' });
  });
});

describe('a Mindy subscription ending while the membership is live', () => {
  it('keeps Pro (the membership is its own Pro source)', async () => {
    const revokePro = vi.fn();
    const r = await endAppAccessIfNoOtherSource('m@x.com', sub('sub_a', MINDY_APP_PRODUCT, 'canceled'), {
      listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_m', MEMBER, 'active')]),
      listPurchases: vi.fn().mockResolvedValue([]),
      isAdvocate: () => false,
      revokePro,
      revokeTeam: vi.fn().mockResolvedValue({ ok: true }),
    });
    expect(r).toMatchObject({ action: 'kept', keep: 'live_membership', revokedPro: false });
    expect(revokePro).not.toHaveBeenCalled();
  });
});
