/**
 * Executes the REAL migration SQL (20261213_data_coverage_gaps.sql) in an in-process Postgres (PGlite) and proves the
 * gap log's database contract: increments accumulate per day/key, bounds reject free text, the backlog view applies
 * the >= 3 distinct days rule, and anon/authenticated can neither read nor call it. Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(join(process.cwd(), 'supabase/migrations/20261213_data_coverage_gaps.sql'), 'utf8');
const db = new PGlite();
const call = (token: string, reason = 'unresolved_publisher', surface = 'mcp', hits = 1) =>
  db.query(`SELECT log_coverage_gap('forecast','agency',$1,$2,$3,$4)`, [token, reason, surface, hits]);

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;`);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // idempotent: a second apply must not fail
});

describe('data_coverage_gaps migration', () => {
  it('accumulates hits for the same day + key and keeps surfaces separate', async () => {
    await call('NOAA'); await call('NOAA'); await call('NOAA', 'unresolved_publisher', 'maps');
    const rows = (await db.query<{ surface: string; hits: number }>(
      `SELECT surface, hits FROM data_coverage_gaps WHERE token='NOAA' ORDER BY surface`)).rows;
    expect(rows).toEqual([{ surface: 'maps', hits: 1 }, { surface: 'mcp', hits: 2 }]);
  });

  it('caps a single increment at 100 and floors it at 1', async () => {
    await call('CAPTEST', 'unresolved_publisher', 'mcp', 10_000);
    await call('FLOORTEST', 'unresolved_publisher', 'mcp', -5);
    const r = (await db.query<{ token: string; hits: number }>(
      `SELECT token, hits FROM data_coverage_gaps WHERE token IN ('CAPTEST','FLOORTEST') ORDER BY token`)).rows;
    expect(r).toEqual([{ token: 'CAPTEST', hits: 100 }, { token: 'FLOORTEST', hits: 1 }]);
  });

  it('rejects free text: an over-long token or a non-slug reason/surface cannot be stored', async () => {
    await expect(call('X'.repeat(81))).rejects.toThrow();
    await expect(call('OK', 'Drop Table')).rejects.toThrow();
    await expect(call('OK', 'unresolved_publisher', 'MCP; --')).rejects.toThrow();
  });

  it('backlog marks a token a candidate only after hits on >= 3 distinct days in 30', async () => {
    await db.exec(`
      INSERT INTO data_coverage_gaps (day, domain, gap_kind, token, reason, surface, hits) VALUES
        (CURRENT_DATE - 1, 'forecast','agency','USAID','unresolved_publisher','mcp',1),
        (CURRENT_DATE - 2, 'forecast','agency','USAID','unresolved_publisher','mcp',4),
        (CURRENT_DATE - 9, 'forecast','agency','USAID','unresolved_publisher','find',1),
        (CURRENT_DATE - 1, 'forecast','agency','TWODAYS','unresolved_publisher','mcp',50),
        (CURRENT_DATE - 2, 'forecast','agency','TWODAYS','unresolved_publisher','mcp',50),
        (CURRENT_DATE - 40,'forecast','agency','OLD','unresolved_publisher','mcp',9),
        (CURRENT_DATE - 41,'forecast','agency','OLD','unresolved_publisher','mcp',9),
        (CURRENT_DATE - 42,'forecast','agency','OLD','unresolved_publisher','mcp',9);`);
    const b = (await db.query<{ token: string; days_seen_30d: number; hits_30d: number; is_candidate: boolean; surfaces: string[] }>(
      `SELECT token, days_seen_30d::int, hits_30d::int, is_candidate, surfaces FROM coverage_gap_backlog
       WHERE token IN ('USAID','TWODAYS','OLD') ORDER BY token`)).rows;
    expect(b).toEqual([
      { token: 'TWODAYS', days_seen_30d: 2, hits_30d: 100, is_candidate: false, surfaces: ['mcp'] },
      { token: 'USAID', days_seen_30d: 3, hits_30d: 6, is_candidate: true, surfaces: ['find', 'mcp'] },
    ]); // OLD is outside the 30-day window entirely
  });

  it('anon and authenticated cannot read the log or call the increment', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query(`SELECT * FROM data_coverage_gaps`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT * FROM coverage_gap_backlog`)).rejects.toThrow(/permission denied/);
      await expect(call('NOAA')).rejects.toThrow(/permission denied/);
      await db.exec(`RESET ROLE`);
    }
  });

  it('EXECUTE on the increment is held by service_role only (not PUBLIC, anon or authenticated)', async () => {
    const sig = 'log_coverage_gap(text,text,text,text,text,integer)';
    const priv = async (role: string) => (await db.query<{ p: boolean }>(`SELECT has_function_privilege('${role}', '${sig}', 'EXECUTE') AS p`)).rows[0].p;
    expect(await priv('anon')).toBe(false);
    expect(await priv('authenticated')).toBe(false);
    expect(await priv('service_role')).toBe(true);
  });

  it('service_role can call the increment and read the backlog', async () => {
    await db.exec(`SET ROLE service_role`);
    await call('SERVICEOK');
    const r = await db.query(`SELECT 1 FROM coverage_gap_backlog WHERE token='SERVICEOK'`);
    await db.exec(`RESET ROLE`);
    expect(r.rows).toHaveLength(1);
  });

  it('stores no identity: the table has no user/email/session/ip column', async () => {
    const cols = (await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name='data_coverage_gaps'`)).rows.map((c) => c.column_name);
    expect(cols.sort()).toEqual(['day', 'domain', 'first_seen', 'gap_kind', 'hits', 'last_seen', 'reason', 'surface', 'token']);
  });
});
