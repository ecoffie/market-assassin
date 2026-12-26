/**
 * Forward + rollback proof for 20261220_llm_usage_eval_fixture.sql in PGlite. Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8').replace(/NOTIFY pgrst[^;]*;/g, '');
const BASE = read('supabase/migrations/20260608_llm_usage_cost.sql');
const PREV = read('supabase/migrations/20261204_llm_usage_cache_reasoning_tokens.sql');
const FORWARD = read('supabase/migrations/20261220_llm_usage_eval_fixture.sql');
const ROLLBACK = read('supabase/rollbacks/20261220_llm_usage_eval_fixture.down.sql');
const LEDGER_ROW = '20261220_llm_usage_eval_fixture.sql';
const NEW_COLS = ['eval_pass', 'fixture_id'];

const db = new PGlite();
const cols = async () => (await db.query<{ column_name: string; is_nullable: string; column_default: string | null }>(
  `SELECT column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'llm_usage_log' ORDER BY column_name`)).rows;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const rows = async () => (await db.query<{ n: number; cost: string }>('SELECT count(*)::int AS n, sum(cost_usd)::text AS cost FROM public.llm_usage_log')).rows[0];

beforeAll(async () => {
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.exec(BASE);
  await db.exec(PREV);
  await db.query(`INSERT INTO public.llm_usage_log (user_email, tool, provider, model, prompt_tokens, completion_tokens, cost_usd)
                  VALUES ('a@example.com', 'mindy_chat', 'openai', 'gpt-4o', 1000, 100, 0.00350)`);
});

describe('20261220 llm_usage_log eval fixture columns', () => {
  it('forward adds nullable fixture_id and eval_pass with no default, keeping existing rows intact', async () => {
    const before = await rows();
    await db.exec(FORWARD);
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    const added = (await cols()).filter((c) => NEW_COLS.includes(c.column_name));
    expect(added.map((c) => c.column_name)).toEqual(NEW_COLS);
    for (const c of added) { expect(c.is_nullable).toBe('YES'); expect(c.column_default).toBeNull(); }
    expect(await rows()).toEqual(before);
    // A row written before the migration reads NULL in both new columns: unknown, never a default fail or fixture.
    const preexisting = (await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.llm_usage_log WHERE tool = 'mindy_chat' AND fixture_id IS NULL AND eval_pass IS NULL`)).rows[0];
    expect(preexisting.n).toBe(1);
  });

  it('is rerunnable and writes model, fixture_id, eval_pass, and cost_usd on the same row', async () => {
    await db.exec(FORWARD);
    await db.query(`INSERT INTO public.llm_usage_log (tool, job, provider, model, prompt_tokens, completion_tokens, cost_usd, fixture_id, eval_pass)
                    VALUES ('notice_verify', 'extraction', 'openai', 'gpt-4o', 500, 100, 0.00225, 'winhall-brook-2026-12', true)`);
    const saved = (await db.query<{ model: string; fixture_id: string; eval_pass: boolean; cost_usd: string }>(
      `SELECT model, fixture_id, eval_pass, cost_usd::text FROM public.llm_usage_log WHERE fixture_id = 'winhall-brook-2026-12'`)).rows[0];
    expect(saved).toEqual({ model: 'gpt-4o', fixture_id: 'winhall-brook-2026-12', eval_pass: true, cost_usd: '0.00225' });
  });

  it('rollback drops only fixture_id and eval_pass, keeps rows and cost, deletes ledger row, and reruns', async () => {
    const before = await rows();
    await db.exec(ROLLBACK);
    expect((await cols()).some((c) => NEW_COLS.includes(c.column_name))).toBe(false);
    expect(await rows()).toEqual(before);
    expect(await ledger()).not.toContain(LEDGER_ROW);
    await db.exec(ROLLBACK);
    expect(await rows()).toEqual(before);
  });

  it('re-applies cleanly after rollback', async () => {
    await db.exec(FORWARD);
    expect((await cols()).filter((c) => NEW_COLS.includes(c.column_name))).toHaveLength(2);
  });
});
