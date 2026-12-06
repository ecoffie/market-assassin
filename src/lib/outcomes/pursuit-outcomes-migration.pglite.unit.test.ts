/**
 * The pursuit_outcomes migration on real Postgres (PGlite), with the real migration file (NOT applied to any live DB):
 * - §10 RLS: another user (anon / authenticated) cannot read anyone's outcomes; only the server role can;
 * - the outcome / evidence vocabularies are enforced by the database;
 * - idempotent: applying it twice changes nothing; deleting the pursuit deletes its outcome.
 */
import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATION = readFileSync(join(process.cwd(), 'supabase/migrations/20261129_pursuit_outcomes.sql'), 'utf8');
const P = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

async function freshDb() {
  const pg = new PGlite();
  // As in Supabase: the server role bypasses RLS; anon and authenticated do not.
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  // Supabase grants every new public table to anon/authenticated by default; the migration must take that back.
  await pg.exec('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;');
  // The pursuit table as far as this migration depends on it (legacy permissive access, like production).
  await pg.exec('CREATE TABLE public.user_pipeline (id uuid PRIMARY KEY, user_email text NOT NULL); GRANT ALL ON public.user_pipeline TO anon, authenticated, service_role;');
  await pg.exec(MIGRATION);
  await pg.exec(`INSERT INTO public.user_pipeline (id, user_email) VALUES ('${P}', 'owner@example.com');`);
  return pg;
}

const insertRow = (outcome = 'won', evidence = 'CONFIRMED') =>
  `INSERT INTO public.pursuit_outcomes (pursuit_id, outcome, evidence_class, solicitation_key, checked_at) VALUES ('${P}', '${outcome}', '${evidence}', 'W912DY25R0042', now())`;

describe('pursuit_outcomes migration', () => {
  it('only the server role can read or write; anon and authenticated are refused outright', async () => {
    const pg = await freshDb();
    await pg.exec('SET ROLE service_role');
    await pg.query(insertRow());
    expect((await pg.query('SELECT outcome FROM public.pursuit_outcomes')).rows).toEqual([{ outcome: 'won' }]);
    await pg.exec('RESET ROLE');
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      await expect(pg.query('SELECT * FROM public.pursuit_outcomes')).rejects.toThrow(/permission denied/);
      await expect(pg.query(insertRow('lost'))).rejects.toThrow(/permission denied/);
      await pg.exec('RESET ROLE');
    }
  });

  it('enforces the outcome and evidence vocabularies', async () => {
    const pg = await freshDb();
    await expect(pg.query(insertRow('maybe'))).rejects.toThrow(/check constraint/);
    await expect(pg.query(insertRow('won', 'PROBABLE'))).rejects.toThrow(/check constraint/);
    await pg.query(insertRow('no_award_yet', 'NONE'));
    expect((await pg.query('SELECT confirmed_by_user, awards FROM public.pursuit_outcomes')).rows).toEqual([{ confirmed_by_user: false, awards: [] }]);
  });

  it('is idempotent, changes nothing in user_pipeline, and an outcome goes with its pursuit', async () => {
    const pg = await freshDb();
    await pg.query(insertRow());
    await pg.exec(MIGRATION);
    expect((await pg.query('SELECT count(*)::int AS n FROM public.pursuit_outcomes')).rows).toEqual([{ n: 1 }]);
    const cols = (await pg.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'user_pipeline' ORDER BY column_name`)).rows;
    expect(cols).toEqual([{ column_name: 'id' }, { column_name: 'user_email' }]);
    await pg.query(`DELETE FROM public.user_pipeline WHERE id = '${P}'`);
    expect((await pg.query('SELECT count(*)::int AS n FROM public.pursuit_outcomes')).rows).toEqual([{ n: 0 }]);
  });
});
