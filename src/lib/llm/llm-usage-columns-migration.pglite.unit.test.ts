/**
 * Forward + rollback proof for 20261204_llm_usage_cache_reasoning_tokens.sql (#2970 step 1), in a disposable
 * in-process Postgres (PGlite). Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8').replace(/NOTIFY pgrst[^;]*;/g, '');
const BASE = read('supabase/migrations/20260608_llm_usage_cost.sql');
const FORWARD = read('supabase/migrations/20261204_llm_usage_cache_reasoning_tokens.sql');
const ROLLBACK = read('supabase/rollbacks/20261204_llm_usage_cache_reasoning_tokens.down.sql');
const LEDGER_ROW = '20261204_llm_usage_cache_reasoning_tokens.sql';
const NEW_COLS = ['billed_unit', 'billed_units', 'cache_write_tokens', 'cached_input_tokens', 'reasoning_tokens'];

const db = new PGlite();
const cols = async () => (await db.query<{ column_name: string; is_nullable: string; column_default: string | null }>(
  `SELECT column_name, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'llm_usage_log' ORDER BY column_name`)).rows;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const rows = async () => (await db.query<{ n: number; cost: string }>('SELECT count(*)::int AS n, sum(cost_usd)::text AS cost FROM public.llm_usage_log')).rows[0];

beforeAll(async () => {
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.exec(BASE);
  await db.query(`INSERT INTO public.llm_usage_log (user_email, tool, provider, model, prompt_tokens, completion_tokens, cost_usd)
                  VALUES ('a@example.com', 'chat', 'openai', 'gpt-4o', 1000, 100, 0.00350)`);
});

describe('20261204 llm_usage_log cache/reasoning columns', () => {
  it('forward adds five nullable columns with no default, and keeps every existing row', async () => {
    const before = await rows();
    await db.exec(FORWARD);
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    const added = (await cols()).filter((c) => NEW_COLS.includes(c.column_name));
    expect(added.map((c) => c.column_name)).toEqual(NEW_COLS);
    for (const c of added) { expect(c.is_nullable).toBe('YES'); expect(c.column_default).toBeNull(); }
    expect(await rows()).toEqual(before);
    // Existing rows read as unknown (NULL), never a fabricated 0.
    const old = (await db.query<{ cached_input_tokens: number | null }>('SELECT cached_input_tokens FROM public.llm_usage_log')).rows[0];
    expect(old.cached_input_tokens).toBeNull();
  });

  it('is rerunnable, and an extended row inserts; the month view still works', async () => {
    await db.exec(FORWARD);
    await db.query(`INSERT INTO public.llm_usage_log (user_email, tool, provider, model, prompt_tokens, completion_tokens, cost_usd, cached_input_tokens, cache_write_tokens, reasoning_tokens)
                    VALUES ('a@example.com', 'chat', 'claude', 'claude-opus-5-5', 5000, 200, 0.00700, 4000, 500, 50)`);
    const v = (await db.query<{ calls: number }>('SELECT calls::int FROM public.llm_usage_month')).rows[0];
    expect(v.calls).toBe(2);
  });

  it('rollback drops exactly the five columns, keeps every row and cost, deletes only its ledger row, and reruns', async () => {
    const before = await rows();
    await db.exec(ROLLBACK);
    expect((await cols()).some((c) => NEW_COLS.includes(c.column_name))).toBe(false);
    expect(await rows()).toEqual(before);
    expect(await ledger()).not.toContain(LEDGER_ROW);
    await db.exec(ROLLBACK);
    expect(await rows()).toEqual(before);
  });

  it('the forward migration re-applies after the rollback', async () => {
    await db.exec(FORWARD);
    expect((await cols()).filter((c) => NEW_COLS.includes(c.column_name))).toHaveLength(5);
  });
});
