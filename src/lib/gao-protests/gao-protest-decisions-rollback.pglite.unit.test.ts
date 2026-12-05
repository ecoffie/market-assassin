/**
 * Forward + rollback proof for 20261204_gao_protest_decisions.sql (Reviewer B on #2967), in a disposable in-process
 * Postgres (PGlite). Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8').replace(/NOTIFY pgrst[^;]*;/g, '');
const FORWARD = read('supabase/migrations/20261204_gao_protest_decisions.sql');
const ROLLBACK = read('supabase/rollbacks/20261204_gao_protest_decisions.down.sql');
const LEDGER_ROW = '20261204_gao_protest_decisions.sql';

const db = new PGlite();
const tableExists = async () => (await db.query<{ t: string | null }>(`SELECT to_regclass('public.gao_protest_decisions')::text AS t`)).rows[0].t !== null;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);

beforeAll(async () => {
  for (const r of ['anon', 'authenticated', 'service_role']) await db.exec(`CREATE ROLE ${r}`);
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.query(`INSERT INTO public.schema_migrations (version) VALUES ('20261201_other.sql')`);
});

describe('PostgREST sees the change (Reviewer A on #2967)', () => {
  const raw = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  it('the forward migration and the rollback both end by reloading the PostgREST schema cache', () => {
    for (const p of ['supabase/migrations/20261204_gao_protest_decisions.sql', 'supabase/rollbacks/20261204_gao_protest_decisions.down.sql']) {
      expect(raw(p), p).toMatch(/NOTIFY pgrst, 'reload schema';/);
    }
    // In the forward file it is the last statement, after the grants, so the reload sees the final table.
    expect(raw('supabase/migrations/20261204_gao_protest_decisions.sql').trim().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });
});

describe('20261204 gao_protest_decisions rollback', () => {
  it('forward creates the table and accepts a well-formed row', async () => {
    await db.exec(FORWARD);
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    expect(await tableExists()).toBe(true);
    await db.query(`INSERT INTO public.gao_protest_decisions
      (id, case_name, b_number_field, b_numbers, primary_b_number, published_date, raw_text, decision_text, text_status, raw_fragment_count, source_dataset, source_version, source_license)
      VALUES ($1, 'Matter of: Example', 'B-421654.2', '{B-421654}', 'B-421654', '2015-06-15', 'raw', 'Matter of: Example', 'decision_found', 1, 'ds', 'v1', 'CC-BY-4.0')`,
      ['0123456789abcdef0123456789abcdef']);
  });

  it('rollback drops the table, deletes only its own ledger row, and reruns', async () => {
    await db.exec(ROLLBACK);
    expect(await tableExists()).toBe(false);
    expect(await ledger()).toEqual(['20261201_other.sql']);
    await db.exec(ROLLBACK);
    expect(await tableExists()).toBe(false);
  });

  it('no CASCADE: a dependent object makes the rollback fail and change nothing', async () => {
    await db.exec(FORWARD);
    await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
    await db.exec('CREATE VIEW public.gao_dep AS SELECT id FROM public.gao_protest_decisions');
    await expect(db.exec(ROLLBACK)).rejects.toThrow();
    await db.exec('ROLLBACK').catch(() => undefined);
    expect(await tableExists()).toBe(true);
    expect(await ledger()).toContain(LEDGER_ROW);
    await db.exec('DROP VIEW public.gao_dep');
  });

  it('the forward migration re-applies after a rollback', async () => {
    await db.exec(ROLLBACK);
    await db.exec(FORWARD);
    expect(await tableExists()).toBe(true);
  });
});
