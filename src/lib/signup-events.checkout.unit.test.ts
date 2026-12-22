/**
 * checkout_started event (Phase 2: log each checkout step after "Start Trial").
 *
 * The server-side event that marks a checkout initiation. Paired with trial_started (the Stripe
 * webhook) so the scorecard can measure the checkout → trial conversion gap. These tests pin:
 * the recorder writes one row with the right event_type and metadata, never throws, and skips
 * an empty product id. Unlike free_account_created / trial_started, checkout_started is NOT
 * idempotent — each checkout is a distinct event, so there is no dedup lookup.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SignupEventType,
  recordCheckoutStarted,
  type CheckoutStartedOutcome,
} from './signup-events';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));

const NOW = new Date('2026-12-13T17:00:00Z');

/** A minimal supabase-js builder supporting only `.from(t).insert(row)` (the chain recordCheckoutStarted uses). */
function fakeDb(opts: { insertError?: { message: string } } = {}) {
  const inserts: Record<string, unknown>[] = [];
  const db = {
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        inserts.push(row);
        return { error: opts.insertError ?? null };
      },
    }),
  };
  return { db: db as unknown as SupabaseClient, inserts };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe('recordCheckoutStarted: one row per checkout initiation', () => {
  it('writes one checkout_started row with product_id in metadata and the right event_type', async () => {
    const { db, inserts } = fakeDb();
    const outcome: CheckoutStartedOutcome = await recordCheckoutStarted(
      { productId: 'mindy-pro-monthly', source: 'checkout_redirect', metadata: { checkout_id: 'abc-123', billing: 'monthly' } },
      { db },
    );
    expect(outcome).toBe('recorded');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      event_type: SignupEventType.CHECKOUT_STARTED,
      status: 'success',
      source: 'checkout_redirect',
      user_email: null,
    });
    expect((inserts[0] as { metadata: Record<string, unknown> }).metadata).toEqual({
      product_id: 'mindy-pro-monthly',
      checkout_id: 'abc-123',
      billing: 'monthly',
    });
  });

  it('lowercases and stores the email when provided', async () => {
    const { db, inserts } = fakeDb();
    await recordCheckoutStarted(
      { productId: 'mindy-pro-monthly', userEmail: 'Buyer@Example.com' },
      { db },
    );
    expect((inserts[0] as { user_email: string }).user_email).toBe('buyer@example.com');
  });

  it('stores null email when not provided (anonymous checkout)', async () => {
    const { db, inserts } = fakeDb();
    await recordCheckoutStarted({ productId: 'mindy-pro-annual' }, { db });
    expect((inserts[0] as { user_email: unknown }).user_email).toBeNull();
  });

  it('merges caller metadata with product_id (product_id always wins)', async () => {
    const { db, inserts } = fakeDb();
    await recordCheckoutStarted(
      { productId: 'mindy-pro-monthly', metadata: { product_id: 'override-attempt', addon: 'growth' } },
      { db },
    );
    const md = (inserts[0] as { metadata: Record<string, unknown> }).metadata;
    // product_id is always set by the recorder (after the spread), so a caller's product_id is ignored.
    expect(md).toHaveProperty('product_id', 'mindy-pro-monthly');
    expect(md).toHaveProperty('addon', 'growth');
  });

  it('an empty product id is skipped and never reaches the database', async () => {
    const { db, inserts } = fakeDb();
    expect(await recordCheckoutStarted({ productId: '' }, { db })).toBe('skipped');
    expect(inserts).toHaveLength(0);
  });

  it('a failed insert is an error and the outcome is returned (never throws)', async () => {
    const { db, inserts } = fakeDb({ insertError: { message: 'connection refused' } });
    expect(await recordCheckoutStarted({ productId: 'mindy-pro-monthly' }, { db })).toBe('error');
    // The insert was attempted (the row was pushed) but the error is returned, not thrown.
    expect(inserts).toHaveLength(1);
  });

  it('a throwing supabase client is caught and returns error (never throws)', async () => {
    const throwingDb = {
      from: () => ({
        insert: async () => { throw new Error('network timeout'); },
      }),
    } as unknown as SupabaseClient;
    expect(await recordCheckoutStarted({ productId: 'mindy-pro-monthly' }, { db: throwingDb })).toBe('error');
  });
});