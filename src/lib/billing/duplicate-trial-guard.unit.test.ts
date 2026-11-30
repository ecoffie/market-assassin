import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Stripe from 'stripe';
import { MINDY_APP_PRODUCT } from '@/lib/billing/app-subscription-end';
import * as guard from './duplicate-trial-guard';
import { detectDuplicateTrial, duplicateTrialPairs, findOriginalForDuplicateTrial, withCheckTimeout } from './duplicate-trial-guard';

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

  it('flags only one of a pair when two webhooks race', () => {
    const a = sub('sub_a', { created: 100 });
    const b = sub('sub_b', { created: 100 });
    expect([a, b].filter((s) => findOriginalForDuplicateTrial(s, [a, b])).map((s) => s.id)).toEqual(['sub_b']);
  });

  it('flags a new trial when the person already pays', () => {
    expect(findOriginalForDuplicateTrial(sub('sub_b', { created: 200 }), [sub('sub_a', { status: 'active' })])?.id).toBe('sub_a');
  });

  it('leaves alone a trial whose older sibling is set to cancel or already ended, or that is itself set to cancel', () => {
    const b = sub('sub_b', { created: 200 });
    expect(findOriginalForDuplicateTrial(b, [sub('sub_a', { cancel: true })])).toBeNull();
    expect(findOriginalForDuplicateTrial(b, [sub('sub_a', { status: 'canceled' })])).toBeNull();
    expect(findOriginalForDuplicateTrial(sub('sub_b', { created: 200, cancel: true }), [sub('sub_a')])).toBeNull();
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

describe('duplicateTrialPairs (dry-run listing)', () => {
  it('lists each duplicate once against the oldest live original', () => {
    const subs = [sub('sub_c', { created: 300 }), sub('sub_a', { created: 100 }), sub('sub_b', { created: 200 })];
    expect(duplicateTrialPairs(subs).map((p) => [p.duplicate.id, p.original.id])).toEqual([['sub_b', 'sub_a'], ['sub_c', 'sub_a']]);
  });
  it('is empty for one trial', () => {
    expect(duplicateTrialPairs([sub('sub_a')])).toEqual([]);
  });
});

describe('detectDuplicateTrial: detection only, never cancels', () => {
  it('reports the duplicate and the original', async () => {
    const r = await detectDuplicateTrial('Person@Example.com', sub('sub_b', { created: 200 }), {
      listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_a', { created: 100 })]),
    });
    expect(r).toEqual({ action: 'duplicate', duplicateId: 'sub_b', originalId: 'sub_a', originalStatus: 'trialing' });
  });

  it('a failed lookup is check_failed (unknown), never a duplicate or a clean result', async () => {
    const r = await detectDuplicateTrial('p@example.com', sub('sub_b'), { listSubscriptionsForEmail: vi.fn().mockRejectedValue(new Error('stripe down')) });
    expect(r.action).toBe('check_failed');
  });

  it('the module exports no cancel/merge capability, and the webhook never cancels a subscription', () => {
    expect(Object.keys(guard).filter((k) => /cancel|merge|link/i.test(k))).toEqual([]);
    const webhook = readFileSync(join(process.cwd(), 'src/app/api/stripe-webhook/route.ts'), 'utf8');
    expect(webhook).not.toMatch(/subscriptions\.cancel\(/);
  });
});

describe('the webhook duplicate check is time-bounded', () => {
  it('a slow lookup resolves to check_failed at the bound (the grant is never held up)', async () => {
    vi.useFakeTimers();
    const never = new Promise<never>(() => {});
    const p = withCheckTimeout(never as never, 4000);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await p).toEqual({ action: 'check_failed', detail: 'duplicate-trial check timed out after 4000ms' });
    vi.useRealTimers();
  });
  it('a fast result passes through; a thrown lookup is check_failed', async () => {
    expect(await withCheckTimeout(Promise.resolve({ action: 'none' as const }), 4000)).toEqual({ action: 'none' });
    expect((await withCheckTimeout(Promise.reject(new Error('stripe down')), 4000)).action).toBe('check_failed');
  });
  it('the webhook wraps the whole lookup (retrieve included) and dedupes the alert on the duplicate id', () => {
    const webhook = readFileSync(join(process.cwd(), 'src/app/api/stripe-webhook/route.ts'), 'utf8');
    const block = webhook.slice(webhook.indexOf('withCheckTimeout('), webhook.indexOf("dup.action === 'duplicate'"));
    expect(block).toContain('stripe.subscriptions.retrieve(subId)');
    expect(block).toContain('listSubscriptionsForPerson');
    expect(webhook).toMatch(/dedupe: \{ key: 'stripe_webhook_duplicate_trial', fingerprint: dup\.duplicateId \}/);
  });
});

