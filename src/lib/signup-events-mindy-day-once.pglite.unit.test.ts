/**
 * 20261215_signup_events_mindy_day_registered_once.sql (#3439 review), in a disposable in-process Postgres
 * (PGlite). Never touches a real database.
 *
 * Pins: two CONCURRENT recordMindyDayRegistered() calls for the same email (both lookups see no prior row) end
 * with one row, one 'recorded' and one 'already_recorded' — the partial unique index turns the losing insert
 * into 23505. The forward file is safe on a table that already holds duplicates (it relabels, never deletes),
 * is re-runnable, and the rollback drops only the index.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { recordMindyDayRegistered } from './signup-events';

vi.mock('next/server', () => ({ after: (fn: () => unknown) => void fn() }));

const raw = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const read = (p: string) => raw(p).replace(/NOTIFY pgrst[^;]*;/g, '');
const FWD_PATH = 'supabase/migrations/20261215_signup_events_mindy_day_registered_once.sql';
const RB_PATH = 'supabase/rollbacks/20261215_signup_events_mindy_day_registered_once.down.sql';
const LEDGER_ROW = '20261215_signup_events_mindy_day_registered_once.sql';
const INDEX = 'signup_events_mindy_day_registered_once';

const db = new PGlite();

/**
 * The two supabase-js calls recordMindyDayRegistered() makes, run as SQL on PGlite. `lookupBarrier` holds every
 * lookup until `n` lookups have read, so concurrent callers all see "no prior row" before any inserts — the race.
 */
function pgClient(lookupBarrier = 1): SupabaseClient {
  let waiting: (() => void)[] = [];
  const gate = () => new Promise<void>((resolve) => {
    waiting.push(resolve);
    if (waiting.length >= lookupBarrier) { waiting.forEach((r) => r()); waiting = []; }
  });
  return {
    from: () => ({
      select: () => {
        const f: Record<string, unknown> = {};
        const chain = {
          eq: (c: string, v: unknown) => { f[c] = v; return chain; },
          limit: async (n: number) => {
            const r = await db.query('SELECT id FROM public.signup_events WHERE event_type = $1 AND user_email = $2 LIMIT ' + Number(n), [f.event_type, f.user_email]);
            await gate();
            return { data: r.rows, error: null };
          },
        };
        return chain;
      },
      insert: async (row: Record<string, unknown>) => {
        try {
          await db.query(
            'INSERT INTO public.signup_events (event_type, status, user_email, source, metadata) VALUES ($1, $2, $3, $4, $5)',
            [row.event_type, row.status, row.user_email, row.source, JSON.stringify(row.metadata ?? {})],
          );
          return { error: null };
        } catch (e) {
          return { error: { code: (e as { code?: string }).code, message: (e as Error).message } };
        }
      },
    }),
  } as unknown as SupabaseClient;
}

const rows = async (email: string, type = 'mindy_day_registered') =>
  (await db.query<{ id: string }>('SELECT id FROM public.signup_events WHERE event_type = $1 AND user_email = $2', [type, email])).rows;
const hasIndex = async () =>
  (await db.query('SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND indexname = $2', ['public', INDEX])).rows.length === 1;

beforeAll(async () => {
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  // The columns of 20260514_signup_events.sql that these statements touch.
  await db.exec(`CREATE TABLE public.signup_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text NOT NULL, step text, status text NOT NULL DEFAULT 'success',
    user_email text, source text, metadata jsonb DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now())`);
  await db.exec(`CREATE UNIQUE INDEX signup_events_account_verified_once ON public.signup_events (user_email) WHERE event_type = 'account_verified'`);
});

describe('before the migration (the race Codex reported)', () => {
  it('two concurrent calls for one email both insert', async () => {
    const client = pgClient(2);
    const out = await Promise.all([
      recordMindyDayRegistered({ email: 'race-before@example.com' }, { db: client }),
      recordMindyDayRegistered({ email: 'race-before@example.com' }, { db: client }),
    ]);
    expect(out).toEqual(['recorded', 'recorded']);
    expect(await rows('race-before@example.com')).toHaveLength(2);
  });
});

describe('20261215 forward: safe on existing duplicates', () => {
  it('relabels later duplicates (deletes nothing), keeps the earliest row, builds the index, and is re-runnable', async () => {
    await db.query(`INSERT INTO public.signup_events (id, event_type, user_email, metadata, created_at) VALUES
      ('11111111-1111-4111-8111-111111111111', 'mindy_day_registered', 'dup@example.com', '{"name":"first"}', '2026-12-10T10:00:00Z'),
      ('22222222-2222-4222-8222-222222222222', 'mindy_day_registered', 'dup@example.com', '{"name":"second"}', '2026-12-10T10:00:01Z'),
      ('33333333-3333-4333-8333-333333333333', 'mindy_day_registered', 'solo@example.com', '{}', '2026-12-10T11:00:00Z'),
      ('44444444-4444-4444-8444-444444444444', 'account_verified', 'dup@example.com', '{}', '2026-12-10T12:00:00Z')`);
    const total = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.signup_events')).rows[0].n;
    const before = await total();

    await db.exec(read(FWD_PATH));
    await db.exec(read(FWD_PATH));
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);

    expect(await total()).toBe(before); // nothing deleted
    expect(await hasIndex()).toBe(true);
    expect((await rows('dup@example.com')).map((r) => r.id)).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect((await rows('solo@example.com')).map((r) => r.id)).toEqual(['33333333-3333-4333-8333-333333333333']);
    const dupe = await db.query<{ event_type: string; metadata: Record<string, unknown> }>(
      `SELECT event_type, metadata FROM public.signup_events WHERE id = '22222222-2222-4222-8222-222222222222'`);
    expect(dupe.rows[0].event_type).toBe('mindy_day_registered_duplicate');
    expect(dupe.rows[0].metadata).toEqual({ name: 'second', duplicate_of: '11111111-1111-4111-8111-111111111111' });
    // other event types are untouched
    expect(await rows('dup@example.com', 'account_verified')).toHaveLength(1);
  });
});

describe('after the migration: one row per email under concurrency', () => {
  it('two concurrent calls for one email write one row: one recorded, one already_recorded', async () => {
    const client = pgClient(2);
    const out = await Promise.all([
      recordMindyDayRegistered({ email: 'Race@Example.com' }, { db: client }),
      recordMindyDayRegistered({ email: 'race@example.com' }, { db: client }),
    ]);
    expect([...out].sort()).toEqual(['already_recorded', 'recorded']);
    expect(await rows('race@example.com')).toHaveLength(1);
  });

  it('different emails still each record', async () => {
    const client = pgClient(2);
    const out = await Promise.all([
      recordMindyDayRegistered({ email: 'a@example.com' }, { db: client }),
      recordMindyDayRegistered({ email: 'b@example.com' }, { db: client }),
    ]);
    expect(out).toEqual(['recorded', 'recorded']);
  });
});

describe('20261215 rollback', () => {
  it('drops only the index, changes no row, removes the ledger row, and is re-runnable', async () => {
    const snapshot = async () => (await db.query('SELECT id, event_type, user_email FROM public.signup_events ORDER BY id')).rows;
    const before = await snapshot();
    await db.exec(read(RB_PATH));
    await db.exec(read(RB_PATH));
    expect(await hasIndex()).toBe(false);
    expect(await snapshot()).toEqual(before);
    const ledger = (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations')).rows.map((r) => r.version);
    expect(ledger).not.toContain(LEDGER_ROW);
    // re-applying the forward file brings the index back
    await db.exec(read(FWD_PATH));
    expect(await hasIndex()).toBe(true);
  });
});

describe('PostgREST sees the change', () => {
  it('both files reload the schema cache', () => {
    expect(raw(FWD_PATH).trim().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
    expect(raw(RB_PATH)).toMatch(/NOTIFY pgrst, 'reload schema';/);
  });
});
