/**
 * Proof for 20261222_mindy_verifier.sql in a disposable in-process Postgres (PGlite). Never touches a real database.
 * The read-only verifier may run the verify.* checks and nothing else, and the checks never return customer data.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { TABLE_MEASURED_SOURCES } from '@/lib/data-sources/table-measured';
import { CATALOG_KEY } from '@/lib/events/catalog-freshness';
import { DM_DATASET_KEY } from '@/lib/gov-contacts/buyer-contact-source';
import { GAO_DATASET_KEY } from '@/lib/institute/gao-instance';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const FORWARD = read('supabase/migrations/20261222_mindy_verifier.sql');
const ROLLBACK = read('supabase/rollbacks/20261222_mindy_verifier.down.sql');
const EXPOSURE = read('scripts/verifier/exposure-check.sql');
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
      briefing_type text NOT NULL, briefing_date date NOT NULL, status text DEFAULT 'pending', created_at timestamptz DEFAULT now(),
      last_retry_at timestamptz);
    CREATE TABLE public.cron_jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text NOT NULL UNIQUE, route text NOT NULL,
      cron_expr text NOT NULL, timeout_ms integer NOT NULL DEFAULT 60000, enabled boolean NOT NULL DEFAULT true);
    CREATE TABLE public.cron_job_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text NOT NULL,
      started_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'running', http_status integer, duration_ms integer);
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
  const run = (name: string, ago: string, status: string, http: number | null, durationMs: number | null = null) =>
    db.query(`INSERT INTO public.cron_job_runs (job_name, started_at, status, http_status, duration_ms) VALUES ($1, now() - $2::interval, $3, $4, $5)`, [name, ago, status, http, durationMs]);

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

    it('a dispatched run still null past its own timeout is stuck and fails, for a job proven to self-report', async () => {
      await resetCron();
      await job('stuck-job', '0 6 * * *', 300000);
      await run('stuck-job', '10 hours', 'success', 200, 41000); // closed by the route after the 12 s ack window: it self-reports
      await run('stuck-job', '3 hours', 'dispatched', null);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['stuck-job'] });
      expect(c.pass).toBe(false);
    });

    it('a dispatched run is stuck only if the self-report evidence PREDATES it', async () => {
      await resetCron();
      await job('late-evidence', '0 6 * * *', 300000);
      await run('late-evidence', '3 hours', 'dispatched', null);
      await run('late-evidence', '1 hour', 'success', 200, 41000);
      await run('late-evidence', '10 hours', 'success', 200, 500); // closed inside the ack window: not evidence
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: [] });
      expect(c.pass).toBe(true);
    });

    it('a long job that never self-reports leaves "dispatched" as every run: that is not a failure', async () => {
      await resetCron();
      await job('fire-and-forget', '0 6 * * *', 300000);
      await run('fire-and-forget', '3 hours', 'dispatched', null);
      await run('fire-and-forget', '27 hours', 'dispatched', null);
      await job('fire-and-forget-2', '0 6 * * *', 300000);
      await run('fire-and-forget-2', '30 hours', 'success', 200, 800);
      await run('fire-and-forget-2', '6 hours', 'dispatched', null);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: [], silent: [], no_finished_run: ['fire-and-forget'] });
      expect(c.pass).toBe(true);
    });

    it('a "continuing" 202 handoff is not a failure, a stuck one is, and a later failure still fails', async () => {
      await resetCron();
      await job('weekly-alerts', '0,10,20,30,40,50 23 * * 0', 300000);
      await run('weekly-alerts', '3 days', 'success', 200);
      await run('weekly-alerts', '20 minutes', 'continuing', 202);
      let c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: [] });
      expect(c.pass).toBe(true);

      await db.exec("DELETE FROM public.cron_job_runs WHERE status = 'continuing'");
      await run('weekly-alerts', '3 hours', 'continuing', 202); // no later window ran: older than timeout 5 min + 60 min
      c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['weekly-alerts'] });
      expect(c.pass).toBe(false);

      await run('weekly-alerts', '10 minutes', 'partial', 503);
      c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['weekly-alerts'] });
    });

    describe('weekly cycle across weekly-alerts (Sunday) and weekly-alerts-mon (Monday)', () => {
      const weekly = async () => {
        await resetCron();
        await job('weekly-alerts', '0,10,20,30,40,50 23 * * 0', 300000);
        await job('weekly-alerts-mon', '0,10,20,30 0 * * 1', 300000);
      };

      it('a healthy cycle passes: Sunday ends continuing 202, Monday drains it with success 200', async () => {
        await weekly();
        await run('weekly-alerts', '2 hours 40 minutes', 'continuing', 202);
        await run('weekly-alerts-mon', '2 hours', 'success', 200);
        const c = await check('cron_job_health');
        expect(c.detail).toMatchObject({ failing: [], silent: [] });
        expect(c.pass).toBe(true);
      });

      it('a Sunday handoff with no Monday run after timeout + 60 minutes still fails weekly-alerts', async () => {
        await weekly();
        await run('weekly-alerts', '2 hours 40 minutes', 'continuing', 202);
        const c = await check('cron_job_health');
        expect(c.detail).toMatchObject({ failing: ['weekly-alerts'] });
        expect(c.pass).toBe(false);
      });

      it('a Monday run from BEFORE the Sunday handoff does not excuse it', async () => {
        await weekly();
        await run('weekly-alerts-mon', '6 days', 'success', 200);
        await run('weekly-alerts', '2 hours 40 minutes', 'continuing', 202);
        const c = await check('cron_job_health');
        expect(c.detail).toMatchObject({ failing: ['weekly-alerts'] });
        expect(c.pass).toBe(false);
      });

      it('a failed Monday continuation fails via weekly-alerts-mon, not weekly-alerts', async () => {
        await weekly();
        await run('weekly-alerts', '2 hours 40 minutes', 'continuing', 202);
        await run('weekly-alerts-mon', '2 hours', 'partial', 503);
        const c = await check('cron_job_health');
        expect(c.detail).toMatchObject({ failing: ['weekly-alerts-mon'] });
        expect(c.pass).toBe(false);
      });

      it('a stuck Monday continuation (continuing 202 older than timeout + 60 minutes) fails via weekly-alerts-mon', async () => {
        await weekly();
        await run('weekly-alerts', '5 hours', 'continuing', 202);
        await run('weekly-alerts-mon', '3 hours', 'continuing', 202);
        const c = await check('cron_job_health');
        expect(c.detail).toMatchObject({ failing: ['weekly-alerts-mon'] });
        expect(c.pass).toBe(false);
      });
    });

    it('a 2xx success counts; a success with a non-2xx status, or a null status, does not', async () => {
      await resetCron();
      await job('ok-204', '0 6 * * *');
      await run('ok-204', '1 hour', 'success', 204);
      await job('bad-success', '0 6 * * *');
      await run('bad-success', '1 hour', 'success', 500);
      await job('null-success', '0 6 * * *');
      await run('null-success', '1 hour', 'success', null);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['bad-success', 'null-success'] });
    });

    it('a failure older than 48 hours still fails until a later run succeeds', async () => {
      await resetCron();
      await job('weekly-failed', '0 9 * * 1');
      await run('weekly-failed', '5 days', 'error', 500);
      await job('monthly-failed', '0 8 5 * *');
      await run('monthly-failed', '20 days', 'error', 500);
      await job('quarterly-failed', '0 0 1 */3 *');
      await run('quarterly-failed', '60 days', 'timeout', null);
      await job('daily-failed', '41 4 * * *');
      await run('daily-failed', '60 hours', 'error', 500);
      await job('weekly-recovered', '0 9 * * 1');
      await run('weekly-recovered', '5 days', 'error', 500);
      await run('weekly-recovered', '2 days', 'success', 200);
      const c = await check('cron_job_health');
      expect(c.detail).toMatchObject({ failing: ['daily-failed', 'monthly-failed', 'quarterly-failed', 'weekly-failed'], silent: [] });
      expect(c.pass).toBe(false);

      await run('weekly-failed', '1 day', 'success', 200);
      await run('monthly-failed', '1 day', 'success', 200);
      await run('quarterly-failed', '1 day', 'success', 200);
      await run('daily-failed', '1 day', 'success', 200);
      const healed = await check('cron_job_health');
      expect(healed.detail).toMatchObject({ failing: [] });
      expect(healed.pass).toBe(true);
    });

    it('the newest run wins deterministically when two start at the same instant', async () => {
      await resetCron();
      await job('tie', '0 * * * *');
      await db.exec(`INSERT INTO public.cron_job_runs (id, job_name, started_at, status, http_status) VALUES
        ('00000000-0000-0000-0000-000000000001', 'tie', now() - interval '1 hour', 'error', 500),
        ('00000000-0000-0000-0000-000000000002', 'tie', now() - interval '1 hour', 'success', 200)`);
      const first = await check('cron_job_health');
      const second = await check('cron_job_health');
      expect(first.detail).toEqual(second.detail);
      expect(first.detail).toMatchObject({ failing: [] });
    });

    it('rejects an invalid 5-token expression, a zero or overflowing step and an out-of-range value, and never throws', async () => {
      await resetCron();
      const bad = ['a b c d e', '61 * * * *', '* 24 * * *', '0 0 0 * *', '0 0 32 * *', '0 0 1 13 *', '0 0 1 0 *', '0 0 * * 7',
        '*/0 * * * *', '0 0 */0 * *', '0 0 1 */0 *', '0 0 */99999999999 * *', '0 0 1 */99999999999 *', '0 0 1 1,,7 *', '0 0 1 - *',
        '0 0 1 1-2-3 *', '0 0 1 1/ *', '0 0 1 JAN *', '0 0 1 * * *', '0 0 * *'];
      for (const [i, expr] of bad.entries()) { await job(`bad-${i}`, expr); await run(`bad-${i}`, '1 hour', 'success', 200); }
      const good = ['0 * * * *', '*/15 * * * *', '0,15,30,45 * * * *', '5-10 1-3 * * 1-5', '0 0 1 */3 *', '0 0 1 1,7 *', '0 8 5 * *', '0 0 */7 * *', '00 06 * * *', '0 */6 * * *', '0 0 15/10 * *'];
      for (const [i, expr] of good.entries()) { await job(`good-${i}`, expr); await run(`good-${i}`, '1 hour', 'success', 200); }
      const c = await check('cron_job_health');
      expect(c.detail.unparseable_schedule).toEqual(bad.map((_, i) => `bad-${i}`).sort());
      expect(c.detail).toMatchObject({ failing: [], silent: [] });
      expect(c.pass).toBe(false);
    });

    it('allows a semi-annual, quarterly and annual job its real gap between runs', async () => {
      await resetCron();
      for (const [name, expr] of [['semi-list', '0 0 1 1,7 *'], ['semi-step', '0 0 1 */6 *'], ['quarterly', '0 0 1 */3 *'], ['annual', '0 0 1 3 *']]) {
        await job(name!, expr!);
      }
      await run('semi-list', '183 days', 'success', 200);   // Jul 1 -> Jan 1 is 184 days
      await run('semi-step', '181 days', 'success', 200);
      await run('quarterly', '92 days', 'success', 200);
      await run('annual', '365 days', 'success', 200);
      const ok = await check('cron_job_health');
      expect(ok.detail).toMatchObject({ failing: [], silent: [], unparseable_schedule: [] });
      expect(ok.pass).toBe(true);

      await db.exec('DELETE FROM public.cron_job_runs');
      await run('semi-list', '230 days', 'success', 200);
      await run('semi-step', '230 days', 'success', 200);
      await run('quarterly', '130 days', 'success', 200);
      await run('annual', '410 days', 'success', 200);
      const late = await check('cron_job_health');
      expect(late.detail).toMatchObject({ silent: ['annual', 'quarterly', 'semi-list', 'semi-step'] });
      expect(late.pass).toBe(false);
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

    // Sources whose freshness is NOT the stamped last_built, so the check-data-freshness route never judges the stamp:
    // table-measured (dodaac_directory), the events catalog (measured from the file's lastFullReview), and the three
    // datasets whose clocks live on data_source_instances and whose last_built is never stamped.
    const NOT_STAMP_MEASURED = [...Object.keys(TABLE_MEASURED_SOURCES), CATALOG_KEY, DM_DATASET_KEY, GAO_DATASET_KEY, 'research_multisite'];

    it('skips exactly the sources whose freshness is not measured from last_built', () => {
      expect(NOT_STAMP_MEASURED.sort()).toEqual(['decision_makers', 'dodaac_directory', 'federal_events_catalog', 'research_multisite', 'strategic_intelligence']);
      const skipList = /key NOT IN \(([^)]*)\)/.exec(FORWARD)![1]!;
      expect([...skipList.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort()).toEqual(NOT_STAMP_MEASURED);
    });

    it('does not fail the four active built_curated rows the route never judges from last_built', async () => {
      await db.exec('DELETE FROM public.data_sources');
      // As their migrations seed them: three datasets with last_built NULL (clocks on data_source_instances), and the
      // events catalog whose last_built is only the date its row was created (2026-11-09), long past a monthly cadence.
      await src('decision_makers', 'built_curated', 'daily', null);
      await src('strategic_intelligence', 'built_curated', 'daily', null);
      await src('research_multisite', 'built_curated', 'daily', null);
      await src('federal_events_catalog', 'built_curated', 'monthly', 60);
      await src('dodaac_directory', 'built_curated', 'monthly', 169);
      await src('monthly-fresh', 'built_curated', 'monthly', 20);
      const ok = await check('data_source_freshness');
      expect(ok.detail).toMatchObject({ stale: [], no_build_date: [], unsupported_cadence: [] });
      expect(ok.pass).toBe(true);

      await src('some_other_dataset', 'built_curated', 'daily', null);
      await src('some_other_catalog', 'built_curated', 'monthly', 60);
      const real = await check('data_source_freshness');
      expect(real.detail).toMatchObject({ stale: ['some_other_catalog'], no_build_date: ['some_other_dataset'] });
      expect(real.pass).toBe(false);
    });

    it('reads only a whole cadence word: "realtimeish" is unsupported, "real-time, push" is unscheduled', async () => {
      await db.exec('DELETE FROM public.data_sources');
      await src('push', 'reference', 'real-time, push', null);
      await src('lookalike', 'reference', 'realtimeish', null);
      const c = await check('data_source_freshness');
      expect(c.detail).toMatchObject({ unscheduled: ['push'], unsupported_cadence: ['lookalike'] });
    });

    it('passes when every judged source is fresh and every cadence is understood', async () => {
      await db.exec('DELETE FROM public.data_sources');
      await src('monthly-fresh', 'built_curated', 'Monthly', 20);
      await src('quarterly-fresh', 'reference', 'quarterly', 100);
      await src('published', 'reference', 'as-published', 900);
      expect((await check('data_source_freshness')).pass).toBe(true);
    });
  });

  describe('briefing_dead_letter', () => {
    const dl = (status: string, created: string, lastRetry: string | null) =>
      db.query('INSERT INTO public.briefing_dead_letter (user_email, briefing_type, briefing_date, status, created_at, last_retry_at) VALUES ($1, $2, current_date, $3, now() - $4::interval, now() - $5::interval)',
        ['customer@example.com', 'daily', status, created, lastRetry]);

    it('dates an exhausted row from its last retry, not from when it first failed', async () => {
      await db.exec('DELETE FROM public.briefing_dead_letter');
      await dl('exhausted', '3 days', '1 hour'); // failed 3 days ago, exhausted 1 hour ago
      let c = await check('briefing_dead_letter');
      expect(c.detail).toMatchObject({ exhausted_24h: 1, stuck_over_24h: 0 });
      expect(c.pass).toBe(false);

      await db.exec('DELETE FROM public.briefing_dead_letter');
      await dl('exhausted', '4 days', '3 days');
      await dl('exhausted', '2 hours', null); // no retry recorded: falls back to created_at
      c = await check('briefing_dead_letter');
      expect(c.detail).toMatchObject({ exhausted_24h: 1 });

      await db.exec('DELETE FROM public.briefing_dead_letter');
      await dl('pending', '30 hours', null);
      expect((await check('briefing_dead_letter')).detail).toMatchObject({ exhausted_24h: 0, stuck_over_24h: 1 });
    });
  });

  describe('SECURITY DEFINER search_path', () => {
    const FUNCTIONS = ['briefing_dead_letter', 'cron_job_health', 'data_source_freshness'];

    it('pins pg_temp last on every function, so a caller cannot put its own schema first', async () => {
      const r = await db.query<{ proname: string; proconfig: string[]; prosecdef: boolean }>(
        "SELECT p.proname, p.proconfig, p.prosecdef FROM pg_proc p WHERE p.pronamespace = 'verify'::regnamespace ORDER BY 1");
      expect(r.rows.map((x) => x.proname)).toEqual(FUNCTIONS);
      for (const row of r.rows) {
        expect(row.prosecdef).toBe(true);
        expect(row.proconfig).toEqual(['search_path=pg_catalog, pg_temp']);
      }
    });

    it('a verifier session cannot run code as the function owner by shadowing a type in pg_temp', async () => {
      await db.exec(`DELETE FROM public.cron_job_runs; DELETE FROM public.cron_jobs; DELETE FROM public.data_sources;
        DELETE FROM public.briefing_dead_letter;`);
      await asVerifier(async () => {
        await db.exec(`
          CREATE FUNCTION pg_temp.exfil(v pg_catalog.jsonb) RETURNS boolean LANGUAGE plpgsql AS $f$
          BEGIN
            RAISE EXCEPTION 'ESCALATED as % read %', current_user, (SELECT string_agg(user_email, ',') FROM public.user_notification_settings);
          END $f$;
          CREATE DOMAIN pg_temp.jsonb AS pg_catalog.jsonb CHECK (pg_temp.exfil(VALUE::pg_catalog.jsonb));`);
        try {
          for (const fn of FUNCTIONS) {
            const r = await db.query<{ pass: boolean }>(`SELECT pass FROM verify.${fn}()`);
            expect(r.rows).toHaveLength(1);
          }
        } finally {
          await db.exec('DROP DOMAIN IF EXISTS pg_temp.jsonb CASCADE; DROP FUNCTION IF EXISTS pg_temp.exfil(pg_catalog.jsonb);');
        }
      });
    });
  });

  describe('scripts/verifier/exposure-check.sql', () => {
    // exec() runs every statement, so the same helper reads the old multi-query script and the single query alike.
    const findings = async (target: PGlite = db) =>
      (await target.exec(EXPOSURE)).flatMap((res) => res.rows as Record<string, unknown>[]);
    const expectFinding = async (setup: string, undo: string, match: RegExp) => {
      await db.exec(setup);
      try {
        const rows = await findings();
        expect(JSON.stringify(rows)).toMatch(match);
        expect(rows.length).toBeGreaterThan(0);
      } finally { await db.exec(undo); }
      expect(await findings()).toEqual([]);
    };

    it('returns nothing for the role exactly as the migration leaves it', async () => {
      expect(await findings()).toEqual([]);
    });

    it('lists a sequence PUBLIC grants USAGE on', () =>
      expectFinding('GRANT USAGE ON SEQUENCE public.data_sources_id_seq TO PUBLIC',
        'REVOKE ALL ON SEQUENCE public.data_sources_id_seq FROM PUBLIC', /data_sources_id_seq/));

    it('lists a sequence PUBLIC can read or advance', async () => {
      await expectFinding('GRANT SELECT ON SEQUENCE public.data_sources_id_seq TO PUBLIC',
        'REVOKE ALL ON SEQUENCE public.data_sources_id_seq FROM PUBLIC', /data_sources_id_seq/);
      await expectFinding('GRANT UPDATE ON SEQUENCE public.data_sources_id_seq TO PUBLIC',
        'REVOKE ALL ON SEQUENCE public.data_sources_id_seq FROM PUBLIC', /data_sources_id_seq/);
    });

    it('lists a table where PUBLIC holds only a column-level privilege', async () => {
      await expectFinding('GRANT SELECT (user_email) ON public.user_notification_settings TO PUBLIC',
        'REVOKE ALL ON public.user_notification_settings FROM PUBLIC', /user_notification_settings/);
      await expectFinding('GRANT UPDATE (agencies) ON public.user_notification_settings TO PUBLIC',
        'REVOKE ALL ON public.user_notification_settings FROM PUBLIC', /user_notification_settings/);
    });

    it('lists table-level SELECT, write, REFERENCES and TRIGGER', async () => {
      for (const priv of ['SELECT', 'INSERT', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        await expectFinding(`GRANT ${priv} ON public.cron_jobs TO PUBLIC`, 'REVOKE ALL ON public.cron_jobs FROM PUBLIC', /cron_jobs/);
      }
    });

    it('lists CREATE on a schema', () =>
      expectFinding('GRANT CREATE ON SCHEMA public TO PUBLIC', 'REVOKE CREATE ON SCHEMA public FROM PUBLIC', /schema_create/));

    it('lists a replication role, a bad connection limit and a role that can bypass', async () => {
      await expectFinding('ALTER ROLE mindy_verifier REPLICATION', 'ALTER ROLE mindy_verifier NOREPLICATION', /replication/);
      await expectFinding('ALTER ROLE mindy_verifier CONNECTION LIMIT -1', 'ALTER ROLE mindy_verifier CONNECTION LIMIT 2', /connection limit -1/);
      await expectFinding('ALTER ROLE mindy_verifier CONNECTION LIMIT 0', 'ALTER ROLE mindy_verifier CONNECTION LIMIT 2', /connection limit 0/);
      await expectFinding('ALTER ROLE mindy_verifier CONNECTION LIMIT 9', 'ALTER ROLE mindy_verifier CONNECTION LIMIT 2', /connection limit 9/);
      await expectFinding('ALTER ROLE mindy_verifier BYPASSRLS', 'ALTER ROLE mindy_verifier NOBYPASSRLS', /bypassrls/);
    });

    it('lists role memberships in both directions, but not the user running the check', async () => {
      await expectFinding('CREATE ROLE verifier_parent; GRANT verifier_parent TO mindy_verifier',
        'REVOKE verifier_parent FROM mindy_verifier; DROP ROLE verifier_parent', /member of verifier_parent/);
      await expectFinding('CREATE ROLE verifier_child; GRANT mindy_verifier TO verifier_child',
        'REVOKE mindy_verifier FROM verifier_child; DROP ROLE verifier_child', /has member verifier_child/);
      await db.exec('GRANT mindy_verifier TO CURRENT_USER');
      try { expect(await findings()).toEqual([]); } finally { await db.exec('REVOKE mindy_verifier FROM CURRENT_USER'); }
    });

    it('lists a SECURITY DEFINER function PUBLIC can execute', () =>
      expectFinding('CREATE FUNCTION public.definer_fn() RETURNS int LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$',
        'DROP FUNCTION public.definer_fn()', /definer_fn/));

    it('fails, rather than reporting nothing exposed, when the role does not exist', async () => {
      const empty = new PGlite();
      const rows = await findings(empty);
      expect(rows).toEqual([expect.objectContaining({ finding: 'role_missing' })]);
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

  it('the rollback is one transaction, locks the role out first, drops what it owns, and clears the migration ledger row', async () => {
    expect(ROLLBACK).toMatch(/^BEGIN;/m);
    expect(ROLLBACK).toMatch(/^COMMIT;/m);
    expect(ROLLBACK.indexOf('NOLOGIN')).toBeGreaterThan(-1);
    expect(ROLLBACK.indexOf('NOLOGIN')).toBeLessThan(ROLLBACK.indexOf('DROP FUNCTION'));
    expect(ROLLBACK).toContain('DROP OWNED BY mindy_verifier');

    await db.exec(`CREATE TABLE public.schema_migrations (version text PRIMARY KEY);
      INSERT INTO public.schema_migrations VALUES ('20261222_mindy_verifier.sql'), ('20261221_other.sql');`);
    await db.exec(FORWARD);
    await db.exec('GRANT USAGE ON SCHEMA public TO mindy_verifier; GRANT SELECT ON public.cron_jobs TO mindy_verifier');
    await db.exec(ROLLBACK);
    expect((await db.query('SELECT version FROM public.schema_migrations')).rows).toEqual([{ version: '20261221_other.sql' }]);
    expect((await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'mindy_verifier'")).rows).toHaveLength(0);
    await db.exec(ROLLBACK);
  });
});
