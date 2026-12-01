/**
 * 20261130_ask_mindy_regression_force_rls.sql on top of 20261129_ask_mindy_regression_runs.sql, in a disposable
 * in-process Postgres (PGlite; never a real database). Proves RLS ends ENABLED and FORCED on both tables, the
 * migration re-applies (idempotent), it is a no-op before the tables exist, and rows survive unchanged.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const BASE = readFileSync(join(process.cwd(), 'supabase/migrations/20261129_ask_mindy_regression_runs.sql'), 'utf8');
const FORCE = readFileSync(join(process.cwd(), 'supabase/migrations/20261130_ask_mindy_regression_force_rls.sql'), 'utf8');
const ROLES = 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;';

async function rls(db: PGlite) {
  const r = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('ask_mindy_regression_runs','ask_mindy_regression_results') ORDER BY relname",
  );
  return r.rows;
}

describe('20261130 force RLS on the regression tables', () => {
  it('forces RLS on both tables, re-applies cleanly and keeps rows', async () => {
    const db = new PGlite();
    await db.exec(ROLES);
    await db.exec(BASE);
    expect((await rls(db)).every((t) => t.relrowsecurity && !t.relforcerowsecurity)).toBe(true);
    await db.exec("INSERT INTO public.ask_mindy_regression_runs (run_id, host) VALUES ('r1', 'https://getmindy.ai')");
    await db.exec(FORCE);
    await db.exec(FORCE);
    const after = await rls(db);
    expect(after).toHaveLength(2);
    expect(after.every((t) => t.relrowsecurity && t.relforcerowsecurity)).toBe(true);
    expect((await db.query("SELECT run_id, host FROM public.ask_mindy_regression_runs")).rows).toEqual([{ run_id: 'r1', host: 'https://getmindy.ai' }]);
    await db.close();
  });
  it('is a no-op before the tables exist (IF EXISTS)', async () => {
    const db = new PGlite();
    await expect(db.exec(FORCE)).resolves.toBeDefined();
    await db.close();
  });
});
