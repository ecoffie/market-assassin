/**
 * Proof for 20261222_mindy_verifier.sql in a disposable in-process Postgres (PGlite). Never touches a real database.
 * The read-only verifier may run the verify.* checks and nothing else, and the checks never return customer data.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { TABLE_MEASURED_SOURCES } from '@/lib/data-sources/table-measured';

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
      cron_expr text NOT NULL, timeout_ms integer NOT NULL DEFAULT 60000, enabled boolean NOT NULL DEFAULT true);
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

  type Check = { pass: boolean; detail: Record<string, unknown> };
  const check = async (fn: string): Promise<Check> =>
    (await asVerifier(() => db.query<Check>(`SELECT pass, detail FROM verify.${fn}()`))).rows[0]!;
  const resetCron = () => db.exec('DELETE FROM public.cron_job_runs; DELETE FROM public.cron_jobs');
  const job = (name: string, expr: string, timeoutMs = 60000) =>
    db.query('INSERT INTO public.cron_jobs (job_name, route, cron_expr, timeout_ms) VALUES ($1, $2, $3, $4)', [name, `/${name}`, expr, timeoutMs]);
  const run = (name: string, ago: string, status: string, http: number | null) =>
    db.query(`INSERT INTO public.cron_job_runs (job_name, started_at, status, http_status) VALUES ($1, now() - $2::interval, $3, $4)`, [name, ago, status, http]);

  describe('cron_job_health', () => {
    it('an in-flight dispatched run (http_status null) does not hide the last finished run or read as a failure', async () => {
      await resetCron();
      await job('long-job', '0 6 * * *', 300000);
      await run('long-job', '10 hours', 'success', 200);
      await run('long-job', '1 minute', 'dispatched', null);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: [] });
      expect(c.pass).toBe(true);
    });

    it('a dispatched run still null past its own timeout is stuck and fails', async () => {
      await resetCron();
      await job('stuck-job', '0 6 * * *', 300000);
      await run('stuck-job', '10 hours', 'success', 200);
      await run('stuck-job', '3 hours', 'dispatched', null);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['stuck-job'] });
      expect(c.pass).toBe(false);
    });

    it('judges silence against each job\'s own schedule, not a flat 7 days', async () => {
      await resetCron();
      await job('refresh-bq-rollups', '0 8 5 * *');
      await run('refresh-bq-rollups', '20 days', 'success', 200);
      await job('weekly-job', '0 9 * * 1');
      await run('weekly-job', '8 days', 'success', 200);
      await job('hourly-job', '0 * * * *');
      await run('hourly-job', '1 hour', 'success', 200);
      const ok = await check('cron_job_health');
      expect(ok.pass).toBe(true);
      expect(ok.detail).toMatchObject({ failing: [], silent: [], unparseable_schedule: [] });

      await db.exec("DELETE FROM public.cron_job_runs WHERE job_name = 'refresh-bq-rollups'");
      await run('refresh-bq-rollups', '45 days', 'success', 200);
      await db.exec("DELETE FROM public.cron_job_runs WHERE job_name = 'weekly-job'");
      await run('weekly-job', '12 days', 'success', 200);
      const late = await check('cron_job_health');
      expect(late.detail).toMatchObject({ silent: ['refresh-bq-rollups', 'weekly-job'] });
      expect(late.pass).toBe(false);
    });

    it('a daily job with no run for days is silent, and a schedule it cannot read is reported, never passed', async () => {
      await resetCron();
      await job('daily-job', '41 4 * * *');
      await run('daily-job', '5 days', 'success', 200);
      await job('odd-job', 'every day please');
      await run('odd-job', '1 hour', 'success', 200);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ silent: ['daily-job'], unparseable_schedule: ['odd-job'] });
      expect(c.pass).toBe(false);
    });
  });

  describe('data_source_freshness', () => {
    const src = (key: string, category: string, cadence: string | null, ago: number | null) =>
      db.query('INSERT INTO public.data_sources (key, name, category, refresh_cadence, last_built) VALUES ($1, $1, $2, $3, current_date - $4::int)', [key, category, cadence, ago]);

    it('judges monthly and weekly sources, and reports a cadence it cannot judge instead of passing it', async () => {
      await db.exec('DELETE FROM public.data_sources');
      await src('monthly-fresh', 'built_curated', 'monthly', 20);
      await src('monthly-stale', 'reference', 'monthly', 90);
      await src('weekly-ingest', 'built_curated', 'weekly, after ingest', 3);
      await src('published', 'reference', 'as-published', 900);
      await src('live', 'built_curated', 'real-time', null);
      await src('odd', 'built_curated', 'after each successful awards ingest', 1);
      await src('blank', 'reference', null, 1);
      await src('dodaac_directory', 'built_curated', 'monthly', null);
      const c = await check('data_source_freshness');
      expect(c.detail).toMatchObject({ stale: ['monthly-stale'], no_build_date: [], unsupported_cadence: ['blank', 'odd'] });
      expect(c.pass).toBe(false);
    });

    it('skips exactly the sources whose freshness is measured from their own table', () => {
      for (const key of Object.keys(TABLE_MEASURED_SOURCES)) expect(FORWARD).toContain(`'${key}'`);
    });

    it('passes when every judged source is fresh and every cadence is understood', async () => {
      await db.exec('DELETE FROM public.data_sources');
      await src('monthly-fresh', 'built_curated', 'Monthly', 20);
      await src('quarterly-fresh', 'reference', 'quarterly', 100);
      await src('published', 'reference', 'as-published', 900);
      expect((await check('data_source_freshness')).pass).toBe(true);
    });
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
