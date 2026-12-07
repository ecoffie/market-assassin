/**
 * Runs the REAL read script and the REAL dry-run fix script (scripts/recompete-followon-*.sql) in an in-process Postgres
 * (PGlite) against a recompete_opportunities table built from the REAL migrations. Synthetic company names only.
 * Never touches a real database.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS = [
  '20260405_recompete_intelligence.sql',
  '20260619_recompete_quality_flag.sql',
  '20260726_recompete_map_loc_source.sql',
  '20260728_recompete_followon_link.sql',
];
const SUPABASE_STUBS = `
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT NULL::jsonb';
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;`;

const READ_SQL = readFileSync(join(process.cwd(), 'scripts/recompete-followon-bad-rows.sql'), 'utf8');
const FIX_SQL = readFileSync(join(process.cwd(), 'scripts/recompete-followon-quarantine-dry-run.sql'), 'utf8');

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  for (const f of MIGRATIONS) await db.exec(readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8'));
}, 60_000);

// parent rows (data_source usaspending) and follow-on rows (usaspending_followon)
const PARENTS: Array<[string, string, string, string, string]> = [
  // contract_id, piid, name, agency, state
  ['p-a', 'PAR-A', 'ACME TEST CO', 'DoD', 'VA'],
  ['p-b', 'PAR-B', 'BETA TEST CO', 'DoD', 'TX'],
  ['p-c', 'PAR-C', 'GAMMA TEST CO', 'DoD', 'CA'],
  ['p-d', 'PAR-D', 'DELTA TEST CO', 'DoD', 'OH'],
  ['p-e', 'PAR-E', 'EPSILON TEST CO', 'DoD', 'WA'],
  ['p-f', 'PAR-F', 'ZETA TEST CO', 'DoD', 'NY'],
  ['p-x', 'PAR-X', 'ETA TEST CO', 'Interior', 'NM'],
];
// contract_id, piid, name, agency, state, obligation, predecessor, quality_flag
type F = [string, string, string, string, string | null, number | null, string | null, string | null];
const FOLLOWONS: F[] = [
  ['f-ns-null', 'FO-1', 'acme test co ', 'DoD', 'MD', 500, 'PAR-A', null], // name/state, live
  ['f-ns-expired', 'FO-2', 'ACME TEST CO', 'DoD', 'MD', 500, 'PAR-A', 'expired'], // name/state, already hidden
  ['f-both-null', 'FO-3', 'BETA TEST CO', 'DoD', 'OK', 0, 'PAR-B', null], // both, live
  ['f-zero-null', 'FO-4', 'GAMMA TEST CO', 'DoD', 'CA', 0, 'PAR-C', null], // zero only, live
  ['f-zero-expired', 'FO-5', 'GAMMA TEST CO', 'DoD', 'CA', 0, 'PAR-C', 'expired'], // zero only, hidden
  ['f-ns-pending', 'FO-6', 'DELTA TEST CO', 'DoD', 'IN', 500, 'PAR-D', 'expired_followon_pending_1'], // in the retry queue
  ['f-clean', 'FO-7', 'EPSILON TEST CO', 'DoD', 'WA', 500, 'PAR-E', null], // same name, same state
  ['f-lost', 'FO-8', 'OTHER TEST CO', 'DoD', 'FL', 500, 'PAR-E', null], // a real loss: different company
  ['f-nullstate', 'FO-9', 'ZETA TEST CO', 'DoD', null, 500, 'PAR-F', null], // unknown state is not a mismatch
  ['f-noparent', 'FO-10', 'ACME TEST CO', 'DoD', 'MD', 500, 'MISSING', null],
  ['f-cross', 'FO-11', 'ETA TEST CO', 'DoD', 'AZ', 500, 'PAR-X', null], // parent at another agency
  ['f-nullamt', 'FO-12', 'ZETA TEST CO', 'DoD', 'NY', null, 'PAR-F', null], // unknown amount is not zero
  ['f-other-flag', 'FO-13', 'ACME TEST CO', 'DoD', 'MD', 500, 'PAR-A', 'placeholder_value'], // hidden for another reason
];

type Row = Record<string, unknown>;
const insert = async () => {
  for (const [id, piid, name, agency, st] of PARENTS) {
    await db.query(
      `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state, data_source)
       VALUES ($1,$2,$3,$4,$5,'usaspending')`, [id, piid, name, agency, st]);
  }
  for (const [id, piid, name, agency, st, amt, pred, flag] of FOLLOWONS) {
    await db.query(
      `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state,
         total_obligation, predecessor_piid, quality_flag, data_source, followon_captured_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'usaspending_followon','2026-12-01T00:00:00Z')`, [id, piid, name, agency, st, amt, pred, flag]);
  }
  // A non-follow-on row with both defects: neither script may touch it.
  await db.query(
    `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state,
       total_obligation, predecessor_piid, data_source)
     VALUES ('not-a-followon', 'NF-1', 'ACME TEST CO', 'DoD', 'MD', 0, 'PAR-A', 'usaspending')`);
};

beforeEach(async () => {
  await db.exec('DELETE FROM recompete_opportunities');
  await insert();
});

const run = async (sql: string): Promise<Row[]> => {
  const results = await db.exec(sql);
  const withRows = results.filter((r) => r.fields.length > 0);
  expect(withRows).toHaveLength(1);
  return withRows[0].rows as Row[];
};
const section = (rows: Row[], name: string) => rows.filter((r) => r.section === name);
const flags = async () =>
  Object.fromEntries((await db.query<{ contract_id: string; quality_flag: string | null }>(
    'SELECT contract_id, quality_flag FROM recompete_opportunities ORDER BY contract_id')).rows.map((r) => [r.contract_id, r.quality_flag]));

describe('follow-on bad-rows read script (real SQL, real table DDL)', () => {
  it('counts the union once, not the sum of the buckets', async () => {
    const rows = await run(READ_SQL);
    const n = (s: string, reason: string) => Number(section(rows, s).find((r) => r.reason === reason)?.n);
    expect(n('population', 'followon_rows')).toBe(FOLLOWONS.length);
    expect(n('bucket', 'name_state')).toBe(6); // f-ns-null, f-ns-expired, f-both-null, f-ns-pending, f-cross, f-other-flag
    expect(n('bucket', 'zero')).toBe(3); // f-both-null, f-zero-null, f-zero-expired
    expect(n('union', 'distinct_bad_rows')).toBe(8); // 6 + 3 - 1 overlap
    expect(section(rows, 'rows')).toHaveLength(8);
    expect(new Set(section(rows, 'rows').map((r) => r.contract_id)).size).toBe(8);
  });

  it('splits by reason and by quality_flag (null shown as a label)', async () => {
    const rows = await run(READ_SQL);
    const by = (s: string, key: 'reason' | 'quality_flag') =>
      Object.fromEntries(section(rows, s).map((r) => [r[key], Number(r.n)]));
    expect(by('by_reason', 'reason')).toEqual({ name_state_only: 5, zero_only: 2, both: 1 });
    expect(by('by_flag', 'quality_flag')).toEqual({
      '(null)': 4, expired: 2, expired_followon_pending_1: 1, placeholder_value: 1,
    });
    expect(section(rows, 'by_reason_flag').reduce((s, r) => s + Number(r.n), 0)).toBe(8);
  });

  it('assigns each row one disposition: flag, already_hidden or verify_source', async () => {
    const rows = await run(READ_SQL);
    const disp = Object.fromEntries(section(rows, 'rows').map((r) => [r.contract_id, r.disposition]));
    expect(disp).toEqual({
      'f-ns-null': 'flag', 'f-both-null': 'flag', 'f-cross': 'flag',
      'f-ns-expired': 'already_hidden', 'f-ns-pending': 'already_hidden', 'f-other-flag': 'already_hidden', 'f-zero-expired': 'already_hidden',
      'f-zero-null': 'verify_source',
    });
  });

  it('excludes clean rows, real losses, unknown state, unknown amount, orphan rows and non-follow-on rows', async () => {
    const ids = new Set(section(await run(READ_SQL), 'rows').map((r) => r.contract_id));
    for (const id of ['f-clean', 'f-lost', 'f-nullstate', 'f-nullamt', 'f-noparent', 'not-a-followon']) expect(ids.has(id)).toBe(false);
  });

  it('shows a cross-agency parent as a possible identifier collision', async () => {
    const rows = await run(READ_SQL);
    expect(Number(section(rows, 'name_state_cross_agency_parent')[0].n)).toBe(1);
    expect(section(rows, 'rows').find((r) => r.contract_id === 'f-cross')?.parent_same_agency).toBe(false);
  });

  it('outputs identifiers and reason codes only, and writes nothing', async () => {
    const before = await flags();
    const rows = await run(READ_SQL);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['contract_id', 'disposition', 'n', 'parent_same_agency', 'piid', 'pre_fix_capture', 'quality_flag', 'reason', 'section']);
    expect(JSON.stringify(rows)).not.toMatch(/TEST CO/i);
    expect(await flags()).toEqual(before);
  });
});

describe('follow-on quarantine dry run (real SQL, real table DDL)', () => {
  it('reports the rows it would flag and leaves every row unchanged', async () => {
    const before = await flags();
    const rows = await run(FIX_SQL);
    expect(Number(section(rows, 'would_flag_total')[0].n)).toBe(3);
    expect(section(rows, 'would_flag_row').map((r) => r.contract_id).sort()).toEqual(['f-both-null', 'f-cross', 'f-ns-null']);
    expect(Object.fromEntries(section(rows, 'would_flag_by_reason').map((r) => [r.reason, Number(r.n)]))).toEqual({ both: 1, name_state_only: 2 });
    expect(Number(section(rows, 'not_changed_already_hidden')[0].n)).toBe(4);
    expect(Number(section(rows, 'not_changed_verify_source')[0].n)).toBe(1);
    expect(await flags()).toEqual(before);
  });

  it('is rolled back: a second run sees the same rows', async () => {
    const first = await run(FIX_SQL);
    const second = await run(FIX_SQL);
    expect(second).toEqual(first);
  });

  it('would change exactly the rows the read script marks disposition = flag', async () => {
    const flagged = section(await run(READ_SQL), 'rows').filter((r) => r.disposition === 'flag').map((r) => r.contract_id).sort();
    const wouldChange = section(await run(FIX_SQL), 'would_flag_row').map((r) => r.contract_id).sort();
    expect(wouldChange).toEqual(flagged);
  });

  it('inside its transaction the update touches only quality_flag on unflagged follow-on rows', async () => {
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const inTx = await flags();
    await db.exec('ROLLBACK');
    const changed = Object.entries(inTx).filter(([, v]) => v === 'followon_state_mismatch').map(([k]) => k).sort();
    expect(changed).toEqual(['f-both-null', 'f-cross', 'f-ns-null']);
    expect(inTx['f-ns-expired']).toBe('expired');
    expect(inTx['f-ns-pending']).toBe('expired_followon_pending_1');
    expect(inTx['f-other-flag']).toBe('placeholder_value');
    expect(inTx['f-zero-null']).toBeNull();
    expect(inTx['not-a-followon']).toBeNull();
    expect(inTx['f-clean']).toBeNull();
    expect((await flags())['f-ns-null']).toBeNull();
  });

  it('the proposed flag hides the rows from the surfaces that filter quality_flag IS NULL', async () => {
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const live = (await db.query<{ contract_id: string }>(
      `SELECT contract_id FROM recompete_opportunities WHERE data_source = 'usaspending_followon' AND quality_flag IS NULL`)).rows.map((r) => r.contract_id);
    await db.exec('ROLLBACK');
    for (const id of ['f-ns-null', 'f-both-null', 'f-cross']) expect(live).not.toContain(id);
    for (const id of ['f-zero-null', 'f-clean', 'f-lost']) expect(live).toContain(id);
  });
});
