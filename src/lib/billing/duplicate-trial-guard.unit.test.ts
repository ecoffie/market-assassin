import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import { cancelIfDuplicateTrial, findOriginalForDuplicateTrial } from './duplicate-trial-guard';

function sub(id: string, o: { status?: string; created?: number; cancel?: boolean; product?: string; price?: string; amount?: number } = {}): Stripe.Subscription {
  return {
    id,
    status: o.status ?? 'trialing',
    created: o.created ?? 100,
    cancel_at_period_end: o.cancel ?? false,
    metadata: {},
    items: { data: [{ price: { id: o.price ?? 'price_pro', product: o.product ?? MINDY_APP_PRODUCT, unit_amount: o.amount ?? 14900 } }] },
  } as unknown as Stripe.Subscription;
}

describe('findOriginalForDuplicateTrial', () => {
  it('flags the newer of two live trials for the same email', () => {
    const first = sub('sub_a', { created: 100 });
    const second = sub('sub_b', { created: 200 });
    expect(findOriginalForDuplicateTrial(second, [first, second])?.id).toBe('sub_a');
    expect(findOriginalForDuplicateTrial(first, [first, second])).toBeNull();
  });

  it('never flags both when two webhooks race on the same pair', () => {
    const a = sub('sub_a', { created: 100 });
    const b = sub('sub_b', { created: 100 });
    const flagged = [a, b].filter((s) => findOriginalForDuplicateTrial(s, [a, b]));
    expect(flagged.map((s) => s.id)).toEqual(['sub_b']);
  });

  it('flags a new trial when the person already pays', () => {
    expect(findOriginalForDuplicateTrial(sub('sub_b', { created: 200 }), [sub('sub_a', { status: 'active' })])?.id).toBe('sub_a');
  });

  it('leaves alone a trial whose older sibling is set to cancel or already ended', () => {
    const b = sub('sub_b', { created: 200 });
    expect(findOriginalForDuplicateTrial(b, [sub('sub_a', { cancel: true })])).toBeNull();
    expect(findOriginalForDuplicateTrial(b, [sub('sub_a', { status: 'canceled' })])).toBeNull();
  });

  it('leaves alone a paid (non-trial) purchase and non-Mindy subscriptions', () => {
    expect(findOriginalForDuplicateTrial(sub('sub_b', { status: 'active', created: 200 }), [sub('sub_a')])).toBeNull();
    expect(findOriginalForDuplicateTrial(sub('sub_b', { created: 200 }), [sub('sub_a', { product: 'prod_other' })])).toBeNull();
  });

  it('lets a Pro holder start a Team trial', () => {
    const team = sub('sub_b', { created: 200, price: 'price_1TZxaaK5zyiZ50PBzhQJ1Pk8', amount: 49900 });
    expect(findOriginalForDuplicateTrial(team, [sub('sub_a')])).toBeNull();
  });
});

describe('cancelIfDuplicateTrial', () => {
  it('cancels the duplicate and keeps the original', async () => {
    const first = sub('sub_a', { created: 100 });
    const second = sub('sub_b', { created: 200 });
    const cancelSubscription = vi.fn().mockResolvedValue(undefined);
    const r = await cancelIfDuplicateTrial('Person@Example.com', second, {
      listSubscriptionsForEmail: vi.fn().mockResolvedValue([first, second]),
      cancelSubscription,
    });
    expect(r).toEqual({ action: 'cancelled', cancelledId: 'sub_b', keptId: 'sub_a' });
    expect(cancelSubscription).toHaveBeenCalledWith('sub_b', expect.stringContaining('sub_a'));
  });

  it('cancels nothing when the lookup fails', async () => {
    const cancelSubscription = vi.fn();
    const r = await cancelIfDuplicateTrial('p@example.com', sub('sub_b'), {
      listSubscriptionsForEmail: vi.fn().mockRejectedValue(new Error('stripe down')),
      cancelSubscription,
    });
    expect(r.action).toBe('check_failed');
    expect(cancelSubscription).not.toHaveBeenCalled();
  });
});
