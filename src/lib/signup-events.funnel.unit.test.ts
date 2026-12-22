/**
 * free_account_created → trial_started funnel (Phase 2, scorecard levers 9 & 10).
 *
 * The two server-side events that close the free→trial blind spot. The decisions are pure; the
 * recorders write one idempotent row to signup_events (event_type is unconstrained TEXT — no migration)
 * and never throw. These tests pin: only an invite is a free account, only a trialing subscription
 * with a trial_start is a trial start, and each recorder writes exactly one row per account / per
 * subscription (a retried invite or a re-fired `subscription.updated` writes one row, not many).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SignupEventType,
  shouldRecordFreeAccountCreated,
  shouldRecordTrialStarted,
  recordFreeAccountCreated,
  recordTrialStarted,
  type TrialSubscriptionSlice,
} from './signup-events';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));

const NOW = new Date('2026-12-13T17:00:00Z');

describe('shouldRecordFreeAccountCreated: only an invite is a new free account', () => {
  it('an invite link is a new free account', () => {
    expect(shouldRecordFreeAccountCreated('invite')).toBe(true);
  });
  it('a recovery link is a returning address, not a new signup', () => {
    expect(shouldRecordFreeAccountCreated('recovery')).toBe(false);
  });
  it('an unset link type is not a new free account', () => {
    expect(shouldRecordFreeAccountCreated(undefined)).toBe(false);
    expect(shouldRecordFreeAccountCreated('')).toBe(false);
  });
});

describe('shouldRecordTrialStarted: only a trialing subscription with a trial_start', () => {
  const trialing = (overrides: Partial<TrialSubscriptionSlice> = {}): TrialSubscriptionSlice => ({
    id: 'sub_1', status: 'trialing', trial_start: 1700000000, trial_end: 1702592000, ...overrides,
  });
  it('trialing with a trial_start is a trial start', () => {
    expect(shouldRecordTrialStarted(trialing())).toBe(true);
  });
  it('active is not a trial start', () => {
    expect(shouldRecordTrialStarted(trialing({ status: 'active' }))).toBe(false);
  });
  it('trialing without a trial_start is not a trial start', () => {
    expect(shouldRecordTrialStarted(trialing({ trial_start: null }))).toBe(false);
    expect(shouldRecordTrialStarted(trialing({ trial_start: undefined }))).toBe(false);
  });
  it('canceled and past_due are not a trial start', () => {
    expect(shouldRecordTrialStarted(trialing({ status: 'canceled' }))).toBe(false);
    expect(shouldRecordTrialStarted(trialing({ status: 'past_due' }))).toBe(false);
  });
});

// ── recorders ───────────────────────────────────────────────────────────────────────────────────

/** A minimal supabase-js builder supporting only the chains the recorders use:
 *  `.from(t).select(c).eq(...).eq(...).limit(1)` (a lookup) and `.from(t).insert(row)` (a write). */
type Builder = {
  eq: (field: string, val: unknown) => Builder;
  limit: () => { data: unknown; error: { message: string } | null };
};
function fakeDb(opts: { prior?: boolean; lookupError?: string; insertError?: { code?: string; message: string } }) {
  const inserts: Record<string, unknown>[] = [];
  const lastFilter: Record<string, unknown> = {};
  const limitResult = (): { data: unknown; error: { message: string } | null } => ({
    data: opts.lookupError ? null : opts.prior ? [{ id: 'prior' }] : [],
    error: opts.lookupError ? { message: opts.lookupError } : null,
  });
  const node = (): Builder => ({
    eq: (field, val) => { lastFilter[field] = val; return node(); },
    limit: limitResult,
  });
  const db = {
    from: () => ({
      select: () => node(),
      insert: async (row: Record<string, unknown>) => { inserts.push(row); return { error: opts.insertError ?? null }; },
    }),
  };
  return { db: db as unknown as SupabaseClient, inserts, lastFilter };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe('recordFreeAccountCreated: one row per email', () => {
  const p = { email: 'New.Person@Example.com', source: 'opportunity_map', metadata: { link_type: 'invite' } };

  it('lowercases the email and writes one free_account_created row', async () => {
    const { db, inserts, lastFilter } = fakeDb({});
    expect(await recordFreeAccountCreated(p, { db })).toBe('recorded');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      event_type: SignupEventType.FREE_ACCOUNT_CREATED,
      status: 'success',
      user_email: 'new.person@example.com',
      source: 'opportunity_map',
    });
    expect((inserts[0] as { metadata: Record<string, unknown> }).metadata).toEqual({ link_type: 'invite' });
    expect(lastFilter).toMatchObject({
      event_type: SignupEventType.FREE_ACCOUNT_CREATED,
      user_email: 'new.person@example.com',
    });
  });

  it('a retried invite (prior row) is already_recorded and writes nothing', async () => {
    const { db, inserts } = fakeDb({ prior: true });
    expect(await recordFreeAccountCreated(p, { db })).toBe('already_recorded');
    expect(inserts).toHaveLength(0);
  });

  it('a failed lookup is an error and writes nothing (never guesses)', async () => {
    const { db, inserts } = fakeDb({ lookupError: 'timeout' });
    expect(await recordFreeAccountCreated(p, { db })).toBe('error');
    expect(inserts).toHaveLength(0);
  });

  it('an anon or non-email identity is skipped and never reaches the database', async () => {
    const { db, inserts } = fakeDb({});
    expect(await recordFreeAccountCreated({ ...p, email: 'anon:abc' }, { db })).toBe('skipped');
    expect(await recordFreeAccountCreated({ ...p, email: 'no-at-sign' }, { db })).toBe('skipped');
    expect(inserts).toHaveLength(0);
  });
});

describe('recordTrialStarted: one row per Stripe subscription', () => {
  const base = {
    email: 'Buyer@Example.com', subscriptionId: 'sub_abc123', customerId: 'cus_xyz',
    trialStart: 1700000000, trialEnd: 1702592000,
  };

  it('writes one trial_started row with the metadata trail and a lowercased email', async () => {
    const { db, inserts, lastFilter } = fakeDb({});
    expect(await recordTrialStarted(base, { db })).toBe('recorded');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      event_type: SignupEventType.TRIAL_STARTED,
      status: 'success',
      user_email: 'buyer@example.com',
      source: 'stripe',
    });
    const md = (inserts[0] as { metadata: Record<string, unknown> }).metadata;
    expect(md).toMatchObject({ subscription_id: 'sub_abc123', customer_id: 'cus_xyz' });
    expect(typeof md.trial_start).toBe('string');
    expect(typeof md.trial_end).toBe('string');
    expect(lastFilter).toMatchObject({ event_type: SignupEventType.TRIAL_STARTED });
    // Dedup is by subscription id, stored in metadata.
    expect(lastFilter['metadata->>subscription_id']).toBe('sub_abc123');
  });

  it('a re-fired subscription.updated (prior row) is already_recorded and writes nothing', async () => {
    const { db, inserts } = fakeDb({ prior: true });
    expect(await recordTrialStarted(base, { db })).toBe('already_recorded');
    expect(inserts).toHaveLength(0);
  });

  it('a missing subscription id is skipped', async () => {
    const { db, inserts } = fakeDb({});
    expect(await recordTrialStarted({ ...base, subscriptionId: '' }, { db })).toBe('skipped');
    expect(inserts).toHaveLength(0);
  });

  it('a null email still records the event with the customer id in metadata', async () => {
    const { db, inserts } = fakeDb({});
    expect(await recordTrialStarted({ ...base, email: null }, { db })).toBe('recorded');
    expect(inserts).toHaveLength(1);
    expect((inserts[0] as { user_email: unknown }).user_email).toBeNull();
    expect((inserts[0] as { metadata: Record<string, unknown> }).metadata).toMatchObject({
      customer_id: 'cus_xyz', subscription_id: 'sub_abc123',
    });
  });

  it('a failed lookup is an error and writes nothing', async () => {
    const { db, inserts } = fakeDb({ lookupError: 'timeout' });
    expect(await recordTrialStarted(base, { db })).toBe('error');
    expect(inserts).toHaveLength(0);
  });
});