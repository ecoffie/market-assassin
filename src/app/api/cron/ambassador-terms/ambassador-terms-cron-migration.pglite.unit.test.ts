/**
 * Forward + rollback proof for 20261116_ambassador_terms_cron.sql (Reviewer A on #2084), in a disposable
 * in-process Postgres (PGlite). Never touches a real database.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const FORWARD = read('supabase/migrations/20261116_ambassador_terms_cron.sql');
const ROLLBACK = read('supabase/rollbacks/20261116_ambassador_terms_cron.down.sql');
const LEDGER_ROW = '20261116_ambassador_terms_cron.sql';

const db = new PGlite();
const jobs = async () => (await db.query<{ job_name: string; enabled: boolean }>('SELECT job_name, enabled FROM public.cron_jobs ORDER BY job_name')).rows;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);

beforeAll(async () => {
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  // cron_jobs as created by 20260604_cron_dispatcher.sql (the columns the forward file and the rollback touch).
  await db.exec(`CREATE TABLE public.cron_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_name text NOT NULL UNIQUE, route text NOT NULL,
    cron_expr text NOT NULL, enabled boolean NOT NULL DEFAULT true, last_run_at timestamptz, last_status text,
    locked_at timestamptz, timeout_ms integer NOT NULL DEFAULT 60000, payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
  await db.query(`INSERT INTO public.cron_jobs (job_name, route, cron_expr) VALUES ('other-job', '/api/cron/other', '0 * * * *')`);
  await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', ['20260604_cron_dispatcher.sql']);
});

describe('20261116 ambassador-terms cron row', () => {
  it('forward inserts the enabled dispatcher row', async () => {
    await db.exec(FORWARD);
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    expect(await jobs()).toEqual([{ job_name: 'ambassador-terms', enabled: true }, { job_name: 'other-job', enabled: true }]);
  });

  it('rollback removes only that row and its ledger row, and re-runs cleanly', async () => {
    await db.exec(ROLLBACK);
    await db.exec(ROLLBACK);
    expect(await jobs()).toEqual([{ job_name: 'other-job', enabled: true }]);
    expect(await ledger()).toEqual(['20260604_cron_dispatcher.sql']);
  });

  it('the forward migration re-applies after the rollback', async () => {
    await db.exec(FORWARD);
    expect((await jobs()).map((j) => j.job_name)).toContain('ambassador-terms');
  });

  it('rollback is a no-op when the tables do not exist', async () => {
    const empty = new PGlite();
    await expect(empty.exec(ROLLBACK)).resolves.toBeDefined();
  });
});
