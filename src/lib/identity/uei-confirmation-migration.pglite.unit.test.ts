/** Runs the REAL 20261130_uei_confirmation.sql (after the real profile-vault migration) in PGlite. Never touches a real DB. */
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const mig = (f: string) => readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8');
let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT NULL::jsonb';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;`);
  await db.exec(mig('20260526_profile_vault.sql'));
  await db.query(`INSERT INTO user_identity_profile (user_email, uei) VALUES ('old@example.com', 'OLDUEI000001')`);
  await db.exec(mig('20261130_uei_confirmation.sql'));
}, 60_000);

describe('20261130_uei_confirmation.sql (real SQL)', () => {
  it('adds the columns; existing rows keep their UEI with source NULL (no backfill) and an empty rejected list', async () => {
    const r = (await db.query<{ uei: string; uei_source: string | null; uei_rejected: string[] }>(
      `SELECT uei, uei_source, uei_rejected FROM user_identity_profile WHERE user_email = 'old@example.com'`)).rows[0];
    expect(r).toEqual({ uei: 'OLDUEI000001', uei_source: null, uei_rejected: [] });
  });
  it('the source CHECK accepts the four values and refuses anything else', async () => {
    await db.query(`UPDATE user_identity_profile SET uei_source = 'user_entered' WHERE user_email = 'old@example.com'`);
    await expect(db.query(`UPDATE user_identity_profile SET uei_source = 'guessed' WHERE user_email = 'old@example.com'`)).rejects.toThrow();
  });
  it('is idempotent (re-runnable)', async () => {
    await db.exec(mig('20261130_uei_confirmation.sql'));
    const cols = (await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'user_identity_profile' AND column_name LIKE 'uei%'`)).rows.map((c) => c.column_name).sort();
    expect(cols).toEqual(['uei', 'uei_confirmed_at', 'uei_evidence', 'uei_rejected', 'uei_source']);
  });
});
