/**
 * Executes the REAL migration 20261222_sam_active_agency_pairs.sql in PGlite (twice: idempotent) and checks what it
 * returns and who may read it. Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync(join(process.cwd(), 'supabase/migrations/20261222_sam_active_agency_pairs.sql'), 'utf8');
const db = new PGlite();

beforeAll(async () => {
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  await db.exec('CREATE TABLE sam_opportunities (notice_id text primary key, department text, sub_tier text, active boolean)');
  await db.exec('GRANT SELECT ON sam_opportunities TO service_role');
  const rows: Array<[string, string | null, string | null, boolean]> = [
    ['a', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION', true],
    ['b', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION', true],
    ['c', 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION', true],
    ['d', 'DEPT OF DEFENSE', 'U.S. TRANSPORTATION COMMAND (USTRANSCOM)', false], // inactive: not a pair
    ['e', null, 'FEDERAL AVIATION ADMINISTRATION', true],
  ];
  for (const r of rows) await db.query('INSERT INTO sam_opportunities VALUES ($1, $2, $3, $4)', r);
  await db.exec(SQL);
  await db.exec(SQL); // idempotent
});

describe('sam_active_agency_pairs', () => {
  it('lists each distinct ACTIVE (department, sub_tier) pair once, with its count; NULLs kept', async () => {
    const r = await db.query<{ department: string | null; sub_tier: string; active_notices: number }>(
      'SELECT department, sub_tier, active_notices FROM sam_active_agency_pairs ORDER BY department NULLS FIRST, sub_tier');
    expect(r.rows).toEqual([
      { department: null, sub_tier: 'FEDERAL AVIATION ADMINISTRATION', active_notices: 1 },
      { department: 'TRANSPORTATION, DEPARTMENT OF', sub_tier: 'FEDERAL AVIATION ADMINISTRATION', active_notices: 2 },
      { department: 'TRANSPORTATION, DEPARTMENT OF', sub_tier: 'FEDERAL HIGHWAY ADMINISTRATION', active_notices: 1 },
    ]);
  });

  it('service_role can read it; anon and authenticated cannot', async () => {
    await db.exec('SET ROLE service_role');
    expect((await db.query('SELECT count(*)::int AS n FROM sam_active_agency_pairs')).rows).toEqual([{ n: 3 }]);
    await db.exec('RESET ROLE');
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query('SELECT 1 FROM sam_active_agency_pairs')).rejects.toThrow(/permission denied/);
      await db.exec('RESET ROLE');
    }
  });

  it('is SECURITY INVOKER (cannot widen access past the table) and writes nothing', () => {
    expect(SQL).toMatch(/WITH \(security_invoker = true\)/);
    expect(SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER TABLE|DROP)\b/i);
  });
});
