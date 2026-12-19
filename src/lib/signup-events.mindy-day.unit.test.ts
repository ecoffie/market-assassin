/**
 * mindy_day_registered event (Phase 2, scorecard lever 10 — lead-magnet→trial funnel).
 *
 * A Mindy Day registration is a lead-magnet capture, not a product account. The external funnels
 * project (govcongiants.com /api/lead, source=mindy-launch) records the lead locally, then calls
 * /api/mindy-launch/send-confirmation on getmindy.ai. That call is the first server-side signal
 * on this side that a registration happened. This test pins: the recorder writes exactly one
 * idempotent row per email (a retried call writes one, not many), lowercases the email, skips
 * anon/non-email identities, and never throws on a lookup or insert failure.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SignupEventType, recordMindyDayRegistered } from './signup-events';

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }) }));

/** A minimal supabase-js builder supporting `.from(t).select(c).eq(...).eq(...).limit(1)` and `.from(t).insert(row)`. */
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

const NOW = new Date('2026-12-13T17:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe('recordMindyDayRegistered: one row per email', () => {
  const p = { email: 'Registrant@Example.com', metadata: { name: 'Jane', gets_zoom: true } };

  it('lowercases the email and writes one mindy_day_registered row', async () => {
    const { db, inserts, lastFilter } = fakeDb({});
    expect(await recordMindyDayRegistered(p, { db })).toBe('recorded');
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      event_type: SignupEventType.MINDY_DAY_REGISTERED,
      status: 'success',
      user_email: 'registrant@example.com',
      source: 'mindy-launch',
    });
    expect((inserts[0] as { metadata: Record<string, unknown> }).metadata).toEqual({ name: 'Jane', gets_zoom: true });
    expect(lastFilter).toMatchObject({
      event_type: SignupEventType.MINDY_DAY_REGISTERED,
      user_email: 'registrant@example.com',
    });
  });

  it('a retried send-confirmation call (prior row) is already_recorded and writes nothing', async () => {
    const { db, inserts } = fakeDb({ prior: true });
    expect(await recordMindyDayRegistered(p, { db })).toBe('already_recorded');
    expect(inserts).toHaveLength(0);
  });

  it('a failed lookup is an error and writes nothing (never guesses)', async () => {
    const { db, inserts } = fakeDb({ lookupError: 'timeout' });
    expect(await recordMindyDayRegistered(p, { db })).toBe('error');
    expect(inserts).toHaveLength(0);
  });

  it('a unique-constraint insert error (23505) is already_recorded, not error', async () => {
    const { db, inserts } = fakeDb({ insertError: { code: '23505', message: 'duplicate key' } });
    expect(await recordMindyDayRegistered(p, { db })).toBe('already_recorded');
    expect(inserts).toHaveLength(1); // the insert was attempted, the DB rejected it
  });

  it('a generic insert error is an error', async () => {
    const { db, inserts } = fakeDb({ insertError: { message: 'rls denied' } });
    expect(await recordMindyDayRegistered(p, { db })).toBe('error');
    expect(inserts).toHaveLength(1);
  });

  it('an anon or non-email identity is skipped and never reaches the database', async () => {
    const { db, inserts } = fakeDb({});
    expect(await recordMindyDayRegistered({ ...p, email: 'anon:abc' }, { db })).toBe('skipped');
    expect(await recordMindyDayRegistered({ ...p, email: 'no-at-sign' }, { db })).toBe('skipped');
    expect(await recordMindyDayRegistered({ ...p, email: '' }, { db })).toBe('skipped');
    expect(inserts).toHaveLength(0);
  });

  it('a custom source is passed through', async () => {
    const { db, inserts } = fakeDb({});
    await recordMindyDayRegistered({ ...p, source: 'youtube' }, { db });
    expect((inserts[0] as { source: string }).source).toBe('youtube');
  });
});