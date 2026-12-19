/**
 * Forward + rollback proof for 20261211_mindy_chat_sessions_pin_changed_at.sql (#3025 P1-1), in a disposable
 * in-process Postgres (PGlite). Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const raw = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const read = (p: string) => raw(p).replace(/NOTIFY pgrst[^;]*;/g, '');
const FWD_PATH = 'supabase/migrations/20261211_mindy_chat_sessions_pin_changed_at.sql';
const RB_PATH = 'supabase/rollbacks/20261211_mindy_chat_sessions_pin_changed_at.down.sql';
const LEDGER_ROW = '20261211_mindy_chat_sessions_pin_changed_at.sql';
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

const db = new PGlite();
const columns = async () => (await db.query<{ column_name: string }>(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'mindy_chat_sessions' ORDER BY column_name`,
)).rows.map((r) => r.column_name);
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const pinnedAt = async (id: string) => (await db.query<{ p: string | null }>('SELECT pinned_at::text AS p FROM public.mindy_chat_sessions WHERE id = $1', [id])).rows[0].p;

/** The statement PATCH /api/app/chat-sessions sends (PostgREST renders the .or() filter as this WHERE clause). */
const guardedWrite = (id: string, pinned: boolean, receivedAt: string) => db.query(
  `UPDATE public.mindy_chat_sessions SET pinned_at = $3::timestamptz, pin_changed_at = $4::timestamptz
   WHERE id = $1 AND user_email = $2 AND (pin_changed_at IS NULL OR pin_changed_at < $4::timestamptz) RETURNING id`,
  [id, 'pro@example.com', pinned ? receivedAt : null, receivedAt],
);

beforeAll(async () => {
  // pgLite defaults to the host timezone, but the assertions below hardcode UTC
  // timestamps (…+00). Force UTC so the test passes on any machine.
  await db.exec("SET TIME ZONE 'UTC'");
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.exec(`CREATE TABLE public.mindy_chat_sessions (id uuid PRIMARY KEY, user_email text NOT NULL, title text, message_count int, updated_at timestamptz DEFAULT now(), pinned_at timestamptz)`);
  await db.query(`INSERT INTO public.mindy_chat_sessions (id, user_email, title, pinned_at) VALUES ($1, 'pro@example.com', 'pinned before', '2025-06-01T00:00:00Z'), ($2, 'pro@example.com', 'plain', NULL)`, [S1, S2]);
});

describe('PostgREST sees the change', () => {
  it('both files end by reloading the schema cache', () => {
    expect(raw(FWD_PATH).trim().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
    expect(raw(RB_PATH)).toMatch(/NOTIFY pgrst, 'reload schema';/);
  });
});

describe('20261211 mindy_chat_sessions.pin_changed_at', () => {
  it('forward adds one nullable column, is re-runnable, and leaves every existing pin alone', async () => {
    const before = await columns();
    await db.exec(read(FWD_PATH));
    await db.exec(read(FWD_PATH));
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    expect((await columns()).filter((c) => !before.includes(c))).toEqual(['pin_changed_at']);
    expect(await pinnedAt(S1)).toBe('2025-06-01 00:00:00+00');
    const stamps = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.mindy_chat_sessions WHERE pin_changed_at IS NOT NULL');
    expect(stamps.rows[0].n).toBe(0);
  });

  it('the guarded write: first change applies, a late original (older stamp) matches no row, in-order writes apply', async () => {
    // S2: original pin received at :00 (still queued), retry at :10, unpin at :20, then the original runs.
    expect((await guardedWrite(S2, true, '2025-06-11T10:00:10Z')).rows).toHaveLength(1);   // retry (first guarded write: NULL stamp)
    expect((await guardedWrite(S2, false, '2025-06-11T10:00:20Z')).rows).toHaveLength(1);  // unpin
    expect((await guardedWrite(S2, true, '2025-06-11T10:00:00Z')).rows).toHaveLength(0);   // late original
    expect(await pinnedAt(S2)).toBeNull();
    expect((await guardedWrite(S2, true, '2025-06-11T10:00:30Z')).rows).toHaveLength(1);   // a genuinely newer pin still works
    expect(await pinnedAt(S2)).toBe('2025-06-11 10:00:30+00');
    // the same instant is not "newer"
    expect((await guardedWrite(S2, false, '2025-06-11T10:00:30Z')).rows).toHaveLength(0);
  });

  it('rollback drops only the column, keeps every pin, removes the ledger row, and is re-runnable', async () => {
    const pinsBefore = [await pinnedAt(S1), await pinnedAt(S2)];
    await db.exec(read(RB_PATH));
    await db.exec(read(RB_PATH));
    expect(await columns()).not.toContain('pin_changed_at');
    expect(await columns()).toContain('pinned_at');
    expect([await pinnedAt(S1), await pinnedAt(S2)]).toEqual(pinsBefore);
    expect(await ledger()).not.toContain(LEDGER_ROW);
  });

  it('re-applying the forward file after a rollback brings the column back empty', async () => {
    await db.exec(read(FWD_PATH));
    const stamps = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.mindy_chat_sessions WHERE pin_changed_at IS NOT NULL');
    expect(stamps.rows[0].n).toBe(0);
  });
});
