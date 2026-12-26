/**
 * Outcome feedback: each email is judged by what Stripe shows after it, against the shadow (no-email) baseline.
 */
import { describe, expect, it } from 'vitest';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  collectOutcomes, outcomeRate, paidMindyInvoices, tallyOutcomes, touchOutcome,
  type PaidMindyInvoice, type Touch,
} from './outcomes';

const NOW = new Date('2026-12-22T12:00:00Z');
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);
const MINDY = 'prod_UI5RXVGKsdywuf';
const paid = (daysAgo: number, upgradePlan = false, amountPaidCents = 4900): PaidMindyInvoice =>
  ({ paidAtMs: at(daysAgo).getTime(), amountPaidCents, upgradePlan });

describe('touchOutcome', () => {
  it('recovery: paid inside 7 days is won, even while the window is still open', () => {
    expect(touchOutcome('recovery', at(10), NOW, [paid(6)])).toBe('won');
    expect(touchOutcome('recovery', at(2), NOW, [paid(1)])).toBe('won');
  });
  it('recovery: no payment is pending until the window closes, then lost', () => {
    expect(touchOutcome('recovery', at(3), NOW, [])).toBe('pending');
    expect(touchOutcome('recovery', at(10), NOW, [])).toBe('lost');
  });
  it('recovery: a payment before the touch or after the window does not count', () => {
    expect(touchOutcome('recovery', at(10), NOW, [paid(11), paid(2)])).toBe('lost');
  });
  it('a $0 invoice is not a payment', () => {
    expect(touchOutcome('recovery', at(10), NOW, [paid(8, false, 0)])).toBe('lost');
  });
  it('a failed Stripe read is unknown, never lost', () => {
    expect(touchOutcome('recovery', at(10), NOW, null)).toBe('unknown');
    expect(touchOutcome('recovery', at(3), NOW, null)).toBe('pending');
  });
  it('expansion: only an annual or Team payment inside 14 days counts', () => {
    expect(touchOutcome('expansion', at(20), NOW, [paid(15)])).toBe('lost');
    expect(touchOutcome('expansion', at(20), NOW, [paid(15, true)])).toBe('won');
    expect(touchOutcome('expansion', at(20), NOW, [paid(5, true)])).toBe('lost');
    expect(touchOutcome('expansion', at(10), NOW, [])).toBe('pending');
  });
});

describe('outcomeRate', () => {
  it('ignores pending and unknown; null with nothing decided', () => {
    expect(outcomeRate({ won: 1, lost: 3 })).toBe(25);
    expect(outcomeRate({ won: 0, lost: 0 })).toBeNull();
  });
});

describe('tallyOutcomes', () => {
  const t = (stage: string, cus: string, status: Touch['status'], daysAgo: number): Touch =>
    ({ workflow: 'recovery', stage, stripe_customer: cus, status, updated_at: at(daysAgo).toISOString() });
  it('splits sent from shadow and reports the lift in points', () => {
    const touches = [
      t('dunning_day0', 'cus_a', 'sent', 10), t('dunning_day0', 'cus_b', 'sent', 10),
      t('dunning_day0', 'cus_c', 'shadow_logged', 10), t('dunning_day0', 'cus_d', 'shadow_logged', 10),
      t('dunning_day0', 'cus_e', 'sent', 2),
    ];
    const pays = new Map<string, PaidMindyInvoice[] | null>([
      ['cus_a', [paid(8)]], ['cus_b', [paid(8)]], ['cus_c', [paid(8)]], ['cus_d', []], ['cus_e', []],
    ]);
    const r = tallyOutcomes(touches, pays, NOW)['recovery/dunning_day0'];
    expect(r.sent).toMatchObject({ won: 2, lost: 0, pending: 1, rate: 100 });
    expect(r.shadow).toMatchObject({ won: 1, lost: 1, rate: 50 });
    expect(r.lift_points).toBe(50);
  });
  it('no baseline means no lift', () => {
    const r = tallyOutcomes([t('dunning_day3', 'cus_a', 'sent', 10)], new Map([['cus_a', []]]), NOW)['recovery/dunning_day3'];
    expect(r.sent.rate).toBe(0);
    expect(r.lift_points).toBeNull();
  });
});

const sub = (id: string, product: string, interval: 'month' | 'year' = 'month') =>
  ({ id, status: 'active', metadata: {}, items: { data: [{ price: { id: `price_${id}`, product, unit_amount: 4900, recurring: { interval } } }] } });
const inv = (id: string, subId: string, paidDaysAgo: number, amount = 4900) =>
  ({ id, subscription: subId, amount_paid: amount, status_transitions: { paid_at: Math.floor(at(paidDaysAgo).getTime() / 1000) } });

function fakeStripe(subs: unknown[], invoices: unknown[], opts: { failInvoices?: boolean } = {}): Stripe {
  return {
    subscriptions: { list: async () => ({ data: subs, has_more: false }) },
    invoices: {
      list: async () => {
        if (opts.failInvoices) throw new Error('stripe down');
        return { data: invoices, has_more: false };
      },
    },
  } as unknown as Stripe;
}

describe('paidMindyInvoices', () => {
  it('keeps only Mindy app invoices and flags annual plans', async () => {
    const stripe = fakeStripe(
      [sub('sub_m', MINDY), sub('sub_y', MINDY, 'year'), sub('sub_other', 'prod_other')],
      [inv('in_1', 'sub_m', 3), inv('in_2', 'sub_y', 2), inv('in_3', 'sub_other', 1)],
    );
    const r = await paidMindyInvoices(stripe, 'cus_x', 0);
    expect(r).toHaveLength(2);
    expect(r.find((p) => p.upgradePlan)).toBeTruthy();
  });
});

function fakeSb(rows: unknown[], error: { message: string } | null = null): SupabaseClient {
  const q = {
    select: () => q, in: () => q, gte: () => q, order: () => q,
    range: async () => ({ data: error ? null : rows, error }),
  };
  return { from: () => q } as unknown as SupabaseClient;
}

describe('collectOutcomes', () => {
  const row = (id: number, cus: string, status: string, daysAgo: number) =>
    ({ id, workflow: 'recovery', stage: 'dunning_day0', stripe_customer: cus, status, updated_at: at(daysAgo).toISOString() });

  it('reads Stripe and tallies sent vs shadow', async () => {
    const stripe = fakeStripe([sub('sub_m', MINDY)], [inv('in_1', 'sub_m', 8)]);
    const r = await collectOutcomes(stripe, fakeSb([row(1, 'cus_a', 'sent', 10), row(2, 'cus_b', 'shadow_logged', 10)]), NOW);
    expect(r.by_stage['recovery/dunning_day0'].sent.won).toBe(1);
    expect(r.by_stage['recovery/dunning_day0'].shadow.won).toBe(1);
    expect(r.incomplete).toBeNull();
  });
  it('a failed Stripe read is unknown and reported, never lost', async () => {
    const stripe = fakeStripe([sub('sub_m', MINDY)], [], { failInvoices: true });
    const r = await collectOutcomes(stripe, fakeSb([row(1, 'cus_a', 'sent', 10)]), NOW);
    expect(r.by_stage['recovery/dunning_day0'].sent).toMatchObject({ unknown: 1, lost: 0, rate: null });
    expect(r.incomplete).toContain('1 customer read(s) failed');
  });
  it('a failed queue read throws (the scorecard reports it, never zeros)', async () => {
    await expect(collectOutcomes(fakeStripe([], []), fakeSb([], { message: 'boom' }), NOW)).rejects.toThrow('boom');
  });
});
