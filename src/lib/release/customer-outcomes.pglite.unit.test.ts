/**
 * Proof for 20261222_mindy_verifier.sql in a disposable in-process Postgres (PGlite). Never touches a real database.
 * The read-only verifier may run the verify.* checks and nothing else, and the checks never return customer data.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const FORWARD = read('supabase/migrations/20261222_mindy_verifier.sql');
const ROLLBACK = read('supabase/rollbacks/20261222_mindy_verifier.down.sql');
const db = new PGlite();

async function asVerifier<T>(fn: () => Promise<T>): Promise<T> {
  await db.exec('SET ROLE mindy_verifier');
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}
const rejects = async (sql: string) => asVerifier(async () => {
  await expect(db.query(sql)).rejects.toThrow(/permission denied|read-only/);
});

beforeAll(async () => {
  // The source tables as their migrations create them (only the columns the checks read, plus the private ones).
  await db.exec(`
    CREATE TABLE public.briefing_dead_letter (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_email text NOT NULL,
      briefing_type text NOT NULL, briefing_date date NOT NULL, status text DEFAULT 'pending', created_at timestamptz DEFAULT now());
    CREATE TABLE public.cron_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text NOT NULL UNIQUE, route text NOT NULL,
      cron_expr text NOT NULL, enabled boolean NOT NULL DEFAULT true);
    CREATE TABLE public.cron_job_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text NOT NULL,
      started_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'running', http_status integer);
    CREATE TABLE public.data_sources (id bigserial PRIMARY KEY, key text UNIQUE NOT NULL, name text NOT NULL, category text NOT NULL,
      refresh_cadence text, last_built date, is_active boolean DEFAULT true);
    CREATE TABLE public.user_notification_settings (user_email text PRIMARY KEY, agencies text[]);
    CREATE FUNCTION public.some_writer() RETURNS void LANGUAGE sql AS $$ DELETE FROM public.user_notification_settings $$;
    REVOKE ALL ON FUNCTION public.some_writer() FROM PUBLIC;
    INSERT INTO public.user_notification_settings VALUES ('customer@example.com', ARRAY['VA']);
    INSERT INTO public.briefing_dead_letter (user_email, briefing_type, briefing_date, status) VALUES ('customer@example.com', 'daily', current_date, 'exhausted');
    INSERT INTO public.cron_jobs (job_name, route, cron_expr) VALUES ('sync-a', '/a', '0 * * * *'), ('sync-b', '/b', '0 * * * *');
    INSERT INTO public.cron_job_runs (job_name, status, http_status) VALUES ('sync-a', 'success', 200), ('sync-b', 'error', 401);
    INSERT INTO public.data_sources (key, name, category, refresh_cadence, last_built) VALUES
      ('fresh', 'Fresh', 'built_curated', 'quarterly', current_date - 10), ('stale', 'Stale', 'reference', 'quarterly', current_date - 400),
      ('undated', 'Undated', 'built_curated', 'quarterly', NULL), ('live', 'Live', 'live_api', 'real-time', NULL);
  `);
  await db.exec(FORWARD);
});

describe('20261222 read-only verifier', () => {
  it('the role cannot read or write any table, or call an ordinary function', async () => {
    await rejects('SELECT * FROM public.user_notification_settings');
    await rejects('SELECT user_email FROM public.briefing_dead_letter');
    await rejects('SELECT * FROM public.cron_jobs');
    await rejects("INSERT INTO public.user_notification_settings VALUES ('x@example.com', NULL)");
    await rejects('SELECT public.some_writer()');
  });

  it('starts read-only, has a connection limit, and is no superuser', async () => {
    const r = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolconnlimit: number; rolconfig: string[] }>(
      "SELECT rolsuper, rolbypassrls, rolconnlimit, rolconfig FROM pg_roles WHERE rolname = 'mindy_verifier'");
    expect(r.rows[0]).toMatchObject({ rolsuper: false, rolbypassrls: false, rolconnlimit: 2 });
    expect(r.rows[0]!.rolconfig).toEqual(expect.arrayContaining(['default_transaction_read_only=on', 'statement_timeout=10s']));
  });

  it('runs the three checks and gets the right verdicts, with counts and keys only', async () => {
    const rows = await asVerifier(async () => {
      const out = [];
      for (const fn of ['briefing_dead_letter', 'cron_job_health', 'data_source_freshness']) {
        out.push(...(await db.query<{ check_name: string; pass: boolean; detail: unknown }>(`SELECT check_name, pass, detail FROM verify.${fn}()`)).rows);
      }
      return out;
    });
    expect(rows.map((r) => [r.check_name, r.pass])).toEqual([['briefing_dead_letter', false], ['cron_job_health', false], ['data_source_freshness', false]]);
    expect(rows[1]!.detail).toMatchObject({ failing: ['sync-b'] });
    expect(rows[2]!.detail).toMatchObject({ stale: ['stale'], no_build_date: ['undated'] });
    expect(JSON.stringify(rows)).not.toContain('@');
  });

  it('forward is re-runnable and the rollback removes everything and re-runs cleanly', async () => {
    await db.exec(FORWARD);
    await db.exec(ROLLBACK);
    await db.exec(ROLLBACK);
    const left = await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'mindy_verifier' UNION ALL SELECT 1 FROM pg_namespace WHERE nspname = 'verify'");
    expect(left.rows).toHaveLength(0);
    expect((await db.query('SELECT count(*)::int AS n FROM public.user_notification_settings')).rows[0]).toEqual({ n: 1 });
  });
});
