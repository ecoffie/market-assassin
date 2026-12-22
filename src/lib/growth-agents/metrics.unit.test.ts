/**
 * The scorecard carries the outcome report, and an outcome failure is reported as such, never as empty results.
 */
import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('./funnel', () => ({ collectFunnel: vi.fn(async () => ({})) }));

import { collectScorecard } from './metrics';

const NOW = new Date('2026-12-22T12:00:00Z');
const empty = { async *[Symbol.asyncIterator]() { /* no rows */ } };
const stripe = { subscriptions: { list: () => empty }, events: { list: () => empty } } as unknown as Stripe;

/** Every read returns no rows; with `failOutcomes`, the outcome read (the only one selecting stripe_customer) fails. */
function sb(failOutcomes: boolean): SupabaseClient {
  return {
    from: () => {
      let cols = '';
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { cols = c; return q; };
      for (const m of ['gte', 'order', 'in', 'eq']) q[m] = () => q;
      q.range = async () => (failOutcomes && cols.includes('stripe_customer')
        ? { data: null, error: { message: 'boom' } }
        : { data: [], error: null });
      q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
      return q;
    },
  } as unknown as SupabaseClient;
}

describe('scorecard outcomes', () => {
  it('includes the outcome report', async () => {
    const card = await collectScorecard(stripe, sb(false), NOW);
    expect(card.outcomes).toMatchObject({ by_stage: {}, incomplete: null });
    expect('outcomes_error' in card).toBe(false);
  });

  it('a failed outcome read is null with the reason, and the rest of the scorecard still returns', async () => {
    const card = await collectScorecard(stripe, sb(true), NOW);
    expect(card.outcomes).toBeNull();
    expect((card as { outcomes_error?: string }).outcomes_error).toContain('boom');
    expect(card.paying_customers).toBe(0);
  });
});
