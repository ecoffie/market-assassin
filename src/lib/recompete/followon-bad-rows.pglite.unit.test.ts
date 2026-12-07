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
  // PAR-S: the same PIID string at two agencies. The follow-on's own agency (DoD) holds the real parent.
  ['p-s1', 'PAR-S', 'SIGMA TEST CO', 'DoD', 'VA'],
  ['p-s2', 'PAR-S', 'SIGMA TEST CO', 'Interior', 'NM'],
  // PAR-W: same PIID at two agencies; the DoD parent is in the follow-on's state, the Interior one is not.
  ['p-w1', 'PAR-W', 'OMEGA TEST CO', 'DoD', 'CO'],
  ['p-w2', 'PAR-W', 'OMEGA TEST CO', 'Interior', 'MT'],
  // PAR-K: two same-name parent rows at the follow-on's agency, one in its state and one not.
  ['p-k1', 'PAR-K', 'KAPPA TEST CO', 'DoD', 'TN'],
  ['p-k2', 'PAR-K', 'KAPPA TEST CO', 'DoD', 'KY'],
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
  ['f-cross', 'FO-11', 'ETA TEST CO', 'DoD', 'AZ', 500, 'PAR-X', null], // the only parent is at another agency
  ['f-nullamt', 'FO-12', 'ZETA TEST CO', 'DoD', 'NY', null, 'PAR-F', null], // unknown amount is not zero
  ['f-other-flag', 'FO-13', 'ACME TEST CO', 'DoD', 'MD', 500, 'PAR-A', 'placeholder_value'], // hidden for another reason
  ['f-shared-ok', 'FO-14', 'SIGMA TEST CO', 'DoD', 'MD', 500, 'PAR-S', null], // shared PIID, DoD parent differs in state: flag
  ['f-shared-wrong', 'FO-15', 'OMEGA TEST CO', 'DoD', 'CO', 500, 'PAR-W', null], // shared PIID, DoD parent matches: must NOT flag
  ['f-conflict', 'FO-16', 'KAPPA TEST CO', 'DoD', 'TN', 500, 'PAR-K', null], // DoD parents disagree: ambiguous, must NOT flag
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
    // f-ns-null, f-ns-expired, f-both-null, f-ns-pending, f-cross, f-other-flag, f-shared-ok, f-shared-wrong, f-conflict
    expect(n('bucket', 'name_state')).toBe(9);
    expect(n('bucket', 'zero')).toBe(3); // f-both-null, f-zero-null, f-zero-expired
    expect(n('union', 'distinct_bad_rows')).toBe(11); // 9 + 3 - 1 overlap
    expect(section(rows, 'rows')).toHaveLength(11);
    expect(new Set(section(rows, 'rows').map((r) => r.contract_id)).size).toBe(11);
  });

  it('splits by reason and by quality_flag (null shown as a label)', async () => {
    const rows = await run(READ_SQL);
    const by = (s: string, key: 'reason' | 'quality_flag') =>
      Object.fromEntries(section(rows, s).map((r) => [r[key], Number(r.n)]));
    expect(by('by_reason', 'reason')).toEqual({ name_state_only: 8, zero_only: 2, both: 1 });
    expect(by('by_flag', 'quality_flag')).toEqual({
      '(null)': 7, expired: 2, expired_followon_pending_1: 1, placeholder_value: 1,
    });
    expect(section(rows, 'by_reason_flag').reduce((s, r) => s + Number(r.n), 0)).toBe(11);
  });

  it('assigns each row one disposition: flag, already_hidden, verify_parent or verify_source', async () => {
    const rows = await run(READ_SQL);
    const disp = Object.fromEntries(section(rows, 'rows').map((r) => [r.contract_id, r.disposition]));
    expect(disp).toEqual({
      'f-ns-null': 'flag', 'f-both-null': 'flag', 'f-shared-ok': 'flag',
      'f-cross': 'verify_parent', 'f-shared-wrong': 'verify_parent', 'f-conflict': 'verify_parent',
      'f-ns-expired': 'already_hidden', 'f-ns-pending': 'already_hidden', 'f-other-flag': 'already_hidden', 'f-zero-expired': 'already_hidden',
      'f-zero-null': 'verify_source',
    });
  });

  it('excludes clean rows, real losses, unknown state, unknown amount, orphan rows and non-follow-on rows', async () => {
    const ids = new Set(section(await run(READ_SQL), 'rows').map((r) => r.contract_id));
    for (const id of ['f-clean', 'f-lost', 'f-nullstate', 'f-nullamt', 'f-noparent', 'not-a-followon']) expect(ids.has(id)).toBe(false);
  });

  it('identifies the parent by PIID plus agency: a shared PIID string does not decide the flag', async () => {
    const rows = await run(READ_SQL);
    const row = (id: string) => section(rows, 'rows').find((r) => r.contract_id === id);
    // The PIID exists at two agencies, but the follow-on's own agency holds a parent in a different state: confirmed.
    expect(row('f-shared-ok')?.parent_match).toBe('same_agency');
    expect(row('f-shared-ok')?.piid_in_multiple_agencies).toBe(true);
    // The follow-on's own-agency parent is in ITS state; only another agency's same-PIID row differs: not evidence.
    expect(row('f-shared-wrong')?.parent_match).toBe('cross_agency_only');
    expect(row('f-shared-wrong')?.disposition).toBe('verify_parent');
    // The only same-name parent is at another agency (PIID not shared in the table twice).
    expect(row('f-cross')?.parent_match).toBe('cross_agency_only');
    expect(row('f-cross')?.piid_in_multiple_agencies).toBe(false);
    // Two own-agency parents disagree on state.
    expect(row('f-conflict')?.parent_match).toBe('same_agency_conflict');
    const byMatch = Object.fromEntries(section(rows, 'by_parent_match').map((r) => [r.parent_match, Number(r.n)]));
    expect(byMatch).toEqual({ same_agency: 6, cross_agency_only: 2, same_agency_conflict: 1 });
    expect(Number(section(rows, 'name_state_piid_in_multiple_agencies')[0].n)).toBe(2);
  });

  it('a zero amount does not override an unconfirmed parent', async () => {
    await db.query(`UPDATE recompete_opportunities SET total_obligation = 0 WHERE contract_id = 'f-shared-wrong'`);
    const rows = await run(READ_SQL);
    const r = section(rows, 'rows').find((x) => x.contract_id === 'f-shared-wrong');
    expect(r?.reason).toBe('both');
    expect(r?.disposition).toBe('verify_parent');
  });

  it('outputs identifiers and reason codes only, and writes nothing', async () => {
    const before = await flags();
    const rows = await run(READ_SQL);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['contract_id', 'disposition', 'n', 'parent_match', 'piid', 'piid_in_multiple_agencies', 'pre_fix_capture', 'quality_flag', 'reason', 'section']);
    expect(JSON.stringify(rows)).not.toMatch(/TEST CO/i);
    expect(await flags()).toEqual(before);
  });
});

const WOULD_FLAG = ['f-both-null', 'f-ns-null', 'f-shared-ok'];

describe('follow-on quarantine dry run (real SQL, real table DDL)', () => {
  it('reports the rows it would flag and leaves every row unchanged', async () => {
    const before = await flags();
    const rows = await run(FIX_SQL);
    expect(Number(section(rows, 'would_flag_total')[0].n)).toBe(3);
    expect(section(rows, 'would_flag_row').map((r) => r.contract_id).sort()).toEqual(WOULD_FLAG);
    expect(Object.fromEntries(section(rows, 'would_flag_by_reason').map((r) => [r.reason, Number(r.n)]))).toEqual({ both: 1, name_state_only: 2 });
    expect(Number(section(rows, 'not_changed_already_hidden')[0].n)).toBe(4);
    expect(Number(section(rows, 'not_changed_verify_parent')[0].n)).toBe(3);
    expect(Number(section(rows, 'not_changed_verify_source')[0].n)).toBe(1);
    expect(await flags()).toEqual(before);
  });

  it('reconciles: would flag + verify_parent = the live rows of the original PIID-only name/state bucket', async () => {
    const rows = await run(FIX_SQL);
    const n = (s: string) => Number(section(rows, s)[0].n);
    expect(n('null_flag_name_state_candidates')).toBe(6);
    expect(n('would_flag_total') + n('not_changed_verify_parent')).toBe(n('null_flag_name_state_candidates'));
  });

  it('does not flag a row whose only evidence is another agency\'s row with the same PIID', async () => {
    const wouldFlag = section(await run(FIX_SQL), 'would_flag_row').map((r) => r.contract_id);
    for (const id of ['f-shared-wrong', 'f-cross', 'f-conflict']) expect(wouldFlag).not.toContain(id);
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
    expect(wouldChange).toEqual(WOULD_FLAG);
  });

  it('inside its transaction the update touches only quality_flag on unflagged follow-on rows', async () => {
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const inTx = await flags();
    await db.exec('ROLLBACK');
    const changed = Object.entries(inTx).filter(([, v]) => v === 'followon_state_mismatch').map(([k]) => k).sort();
    expect(changed).toEqual(WOULD_FLAG);
    expect(inTx['f-ns-expired']).toBe('expired');
    expect(inTx['f-ns-pending']).toBe('expired_followon_pending_1');
    expect(inTx['f-other-flag']).toBe('placeholder_value');
    expect(inTx['f-zero-null']).toBeNull();
    expect(inTx['f-shared-wrong']).toBeNull();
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
    for (const id of WOULD_FLAG) expect(live).not.toContain(id);
    for (const id of ['f-zero-null', 'f-clean', 'f-lost', 'f-cross', 'f-shared-wrong', 'f-conflict']) expect(live).toContain(id);
  });
});
