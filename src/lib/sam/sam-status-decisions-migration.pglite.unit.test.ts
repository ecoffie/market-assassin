/**
 * Migration + rollback proof for 20261110_sam_status_decisions.sql (#1963, Reviewer B), in a disposable
 * in-process Postgres (PGlite). Never touches a real database.
 *
 * Proves: the forward migration applies and is rerunnable; RLS is enabled AND forced; anon /
 * authenticated cannot read or write the audit table while service_role can; the rollback removes the
 * table, the sam_sync_runs.status_reconcile column and its own ledger row only; the rollback is
 * rerunnable; the forward migration re-applies after it; a dependent object makes the rollback fail
 * as a whole (no CASCADE).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const FORWARD = read('supabase/migrations/20261110_sam_status_decisions.sql');
const ROLLBACK = read('supabase/rollbacks/20261110_sam_status_decisions.down.sql');
const LEDGER_ROW = '20261110_sam_status_decisions.sql';

const SETUP = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_user::text $$;
CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false);
CREATE TABLE public.sam_sync_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), status text);
INSERT INTO public.sam_sync_runs (status) VALUES ('success');
INSERT INTO public.schema_migrations (version) VALUES ('20261101_earlier.sql');
-- Supabase-style default grants, which the migration must take back from anon / authenticated.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`;

const db = new PGlite();
const exists = async (rel: string) => (await db.query<{ r: string | null }>(`SELECT to_regclass('${rel}')::text AS r`)).rows[0].r !== null;
const hasColumn = async () => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'sam_sync_runs' AND column_name = 'status_reconcile'`)).rows[0].n === 1;
const priv = async (role: string, p: string) => (await db.query<{ ok: boolean }>(`SELECT has_table_privilege('${role}', 'public.sam_status_decisions', '${p}') AS ok`)).rows[0].ok;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const applyForward = async () => {
  await db.exec(FORWARD);
  await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [LEDGER_ROW]);
};

beforeAll(async () => {
  await db.exec(SETUP);
  await applyForward();
});

describe('20261110_sam_status_decisions forward migration', () => {
  it('creates the audit table and the summary column, and is rerunnable', async () => {
    expect(await exists('public.sam_status_decisions')).toBe(true);
    expect(await hasColumn()).toBe(true);
    await expect(db.exec(FORWARD)).resolves.not.toThrow();
  });
  it('enables AND forces row level security', async () => {
    const r = (await db.query<{ rls: boolean; force: boolean }>(`SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = 'public.sam_status_decisions'::regclass`)).rows[0];
    expect(r).toEqual({ rls: true, force: true });
  });
  it('anon and authenticated have no privilege on the table even under Supabase default grants; service_role can read and write', async () => {
    for (const role of ['anon', 'authenticated']) for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await priv(role, p), `${role} ${p}`).toBe(false);
    for (const p of ['SELECT', 'INSERT', 'UPDATE']) expect(await priv('service_role', p)).toBe(true);
  });
});

describe('20261110_sam_status_decisions rollback', () => {
  it('a dependent object makes the whole rollback fail and change nothing (no CASCADE)', async () => {
    await db.exec('CREATE VIEW public.someone_elses_view AS SELECT id FROM public.sam_status_decisions');
    await expect(db.exec(ROLLBACK)).rejects.toThrow();
    await db.exec('ROLLBACK').catch(() => undefined);
    expect(await exists('public.sam_status_decisions')).toBe(true);
    expect(await hasColumn()).toBe(true);
    expect(await ledger()).toContain(LEDGER_ROW);
    await db.exec('DROP VIEW public.someone_elses_view');
  });
  it('removes the table, the summary column and only its own ledger row; sam_sync_runs keeps its rows', async () => {
    await db.exec(ROLLBACK);
    expect(await exists('public.sam_status_decisions')).toBe(false);
    expect(await hasColumn()).toBe(false);
    expect(await ledger()).toEqual(['20261101_earlier.sql']);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.sam_sync_runs')).rows[0].n).toBe(1);
  });
  it('is rerunnable, and the forward migration re-applies after it', async () => {
    await db.exec(ROLLBACK);
    await applyForward();
    expect(await exists('public.sam_status_decisions')).toBe(true);
    expect(await hasColumn()).toBe(true);
    expect(await priv('anon', 'SELECT')).toBe(false);
    expect(await ledger()).toContain(LEDGER_ROW);
  });
  it('the rollback warns not to run after an apply run until flips are restored', () => {
    expect(ROLLBACK).toMatch(/DO NOT run this file until those flips are restored/);
    expect(ROLLBACK).not.toMatch(/CASCADE;/);
  });
});
