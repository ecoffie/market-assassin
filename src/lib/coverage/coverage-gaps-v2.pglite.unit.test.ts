/**
 * Executes the REAL migrations 20261213 (v1) then 20261214 (v2) in PGlite. v2: request rows are the gap-rate
 * denominator and never demand; the rate counts unresolved gaps only and is NULL (unknown) without requests; purge keeps
 * at least 30 days; anon/authenticated cannot read the rate or purge.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const V1 = readFileSync(join(process.cwd(), 'supabase/migrations/20261213_data_coverage_gaps.sql'), 'utf8');
const V2 = readFileSync(join(process.cwd(), 'supabase/migrations/20261214_data_coverage_gaps_v2.sql'), 'utf8');
const db = new PGlite();
const ins = (day: string, kind: string, token: string, reason: string, hits: number, surface = 'mcp') =>
  db.query(`INSERT INTO data_coverage_gaps (day, domain, gap_kind, token, reason, surface, hits) VALUES (${day}, 'forecast', $1, $2, $3, $4, $5)`, [kind, token, reason, surface, hits]);

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;`);
  await db.exec(V1);
  await db.exec(V2);
  await db.exec(V2); // idempotent
  for (const d of [1, 2, 3]) {
    await ins(`CURRENT_DATE - ${d}`, 'request', '*', 'served', 10);
    await ins(`CURRENT_DATE - ${d}`, 'agency', 'NOAA', 'unresolved_publisher', 2);
    await ins(`CURRENT_DATE - ${d}`, 'agency', 'AIR FORCE', 'publisher_without_forecasts', 3);
  }
  await ins(`CURRENT_DATE - 5`, 'agency', 'LONELY', 'unresolved_publisher', 1, 'maps'); // a gap day with no requests counted
  // Fill-rate day: 6 requests with rows, 2 empty, 2 with an unknown count; 3 gap hits (1 unresolved, 2 dispositioned).
  await ins(`CURRENT_DATE - 7`, 'request', '*', 'served_rows', 6, 'api_forecasts');
  await ins(`CURRENT_DATE - 7`, 'request', '*', 'served_empty', 2, 'api_forecasts');
  await ins(`CURRENT_DATE - 7`, 'request', '*', 'served', 2, 'api_forecasts');
  await ins(`CURRENT_DATE - 7`, 'agency', 'NOAA', 'unresolved_publisher', 1, 'api_forecasts');
  await ins(`CURRENT_DATE - 7`, 'agency', 'AIR FORCE', 'publisher_without_forecasts', 2, 'api_forecasts');
  await ins(`CURRENT_DATE - 200`, 'agency', 'ANCIENT', 'unresolved_publisher', 1);
});

describe('v2 migration', () => {
  it('request rows are never demand: the backlog excludes them', async () => {
    const t = (await db.query<{ token: string }>(`SELECT token FROM coverage_gap_backlog ORDER BY token`)).rows.map((r) => r.token);
    expect(t).not.toContain('*');
    expect(t).toEqual(expect.arrayContaining(['NOAA', 'AIR FORCE']));
  });

  it('gap-rate counts UNRESOLVED gaps only; a disposition never lowers or raises it', async () => {
    const r = (await db.query<{ requests: number; unresolved_gap_hits: number; dispositioned_gap_hits: number; unresolved_gap_rate: string }>(
      `SELECT requests::int, unresolved_gap_hits::int, dispositioned_gap_hits::int, unresolved_gap_rate::text FROM coverage_gap_rate WHERE day = CURRENT_DATE - 1 AND surface = 'mcp'`)).rows[0];
    expect(r).toEqual({ requests: 10, unresolved_gap_hits: 2, dispositioned_gap_hits: 3, unresolved_gap_rate: '0.2000' });
  });

  it('fill-rate = requests with rows ÷ requests with a KNOWN count; unserved demand counts dispositions too', async () => {
    const r = (await db.query<{ requests: number; fill_rate: string; unserved_demand_rate: string; unresolved_gap_rate: string }>(
      `SELECT requests::int, fill_rate::text, unserved_demand_rate::text, unresolved_gap_rate::text FROM coverage_gap_rate WHERE day = CURRENT_DATE - 7 AND surface = 'api_forecasts'`)).rows[0];
    expect(r).toEqual({ requests: 10, fill_rate: '0.7500', unserved_demand_rate: '0.3000', unresolved_gap_rate: '0.1000' });
  });

  it('no requests counted → rate is NULL (unknown), never 0', async () => {
    const r = (await db.query<{ unresolved_gap_rate: string | null }>(`SELECT unresolved_gap_rate FROM coverage_gap_rate WHERE day = CURRENT_DATE - 5 AND surface = 'maps'`)).rows[0];
    expect(r.unresolved_gap_rate).toBeNull();
  });

  it('purge removes rows older than the window and never goes below 30 days', async () => {
    const n = (await db.query<{ purge_coverage_gaps: number }>(`SELECT purge_coverage_gaps(1)`)).rows[0].purge_coverage_gaps;
    expect(n).toBe(1); // only the 200-day-old row: a 1-day request is raised to the 30-day floor
    const left = (await db.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM data_coverage_gaps WHERE token = 'NOAA'`)).rows[0].c;
    expect(left).toBe(4); // 3 recent days + the fill-rate fixture day; nothing recent purged
  });

  it('anon and authenticated cannot read the rate or purge', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query(`SELECT * FROM coverage_gap_rate`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT purge_coverage_gaps(90)`)).rejects.toThrow(/permission denied/);
      await db.exec(`RESET ROLE`);
    }
  });
});
