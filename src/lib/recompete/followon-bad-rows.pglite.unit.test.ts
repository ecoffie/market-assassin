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

// parent rows (data_source usaspending), follow-on rows (usaspending_followon) and sync rows (usaspending-sync)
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
  // PAR-T: parent of the usaspending-sync rows.
  ['p-t', 'PAR-T', 'THETA TEST CO', 'DoD', 'VA'],
  // PAR-U: exists only at another agency than its sync follow-on.
  ['p-u', 'PAR-U', 'UPSILON TEST CO', 'Interior', 'NM'],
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
// The same shape, written by the general USAspending sync (data_source usaspending-sync).
const SYNC: F[] = [
  ['s-flag', 'SY-1', 'THETA TEST CO', 'DoD', 'MD', 500, 'PAR-T', null], // same-agency parent differs in state: flag
  ['s-expired', 'SY-2', 'THETA TEST CO', 'DoD', 'MD', 500, 'PAR-T', 'expired'], // already hidden
  ['s-cross', 'SY-3', 'UPSILON TEST CO', 'DoD', 'AZ', 500, 'PAR-U', null], // only parent is at another agency
  ['s-clean', 'SY-4', 'THETA TEST CO', 'DoD', 'VA', 500, 'PAR-T', null], // same name, same state
];
// Not in the population: no predecessor_piid, and the IDV flavour of the sync. Both carry a name/state mismatch.
const OUT_OF_SCOPE: Array<[string, string, string | null]> = [
  ['s-nopred', 'SY-5', null],
  ['s-idv', 'SY-6', 'PAR-T'],
];
// Dates for the early_start_90d column, all well outside the 120-day window of the clock audit.
const DATES = {
  'p-t': { end: '2026-03-01' },
  'p-k1': { end: '2026-03-01' },
  'p-k2': { end: '2026-01-01' },
  's-flag': { start: '2025-10-01' }, // 151 days before the parent ends: early
  's-expired': { start: '2026-02-01' }, // 28 days: not early
  's-clean': { start: '2025-12-01' }, // exactly 90 days: not early (strictly more than)
  'f-conflict': { start: '2025-11-15' }, // 106 days before one same-agency parent, 47 before the other: ambiguous
} as Record<string, { start?: string; end?: string }>;

type Row = Record<string, unknown>;
const insert = async () => {
  for (const [id, piid, name, agency, st] of PARENTS) {
    await db.query(
      `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state, data_source)
       VALUES ($1,$2,$3,$4,$5,'usaspending')`, [id, piid, name, agency, st]);
  }
  const followon = async (rows: F[], source: string) => {
    for (const [id, piid, name, agency, st, amt, pred, flag] of rows) {
      await db.query(
        `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state,
           total_obligation, predecessor_piid, quality_flag, data_source, followon_captured_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'2026-06-01T00:00:00Z')`, [id, piid, name, agency, st, amt, pred, flag, source]);
    }
  };
  await followon(FOLLOWONS, 'usaspending_followon');
  await followon(SYNC, 'usaspending-sync');
  for (const [id, piid, pred] of OUT_OF_SCOPE) {
    await db.query(
      `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state,
         total_obligation, predecessor_piid, data_source)
       VALUES ($1,$2,'THETA TEST CO','DoD','MD',0,$3,$4)`, [id, piid, pred, id === 's-idv' ? 'usaspending-sync-idv' : 'usaspending-sync']);
  }
  // A non-follow-on row with both defects: neither script may touch it.
  await db.query(
    `INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, place_of_performance_state,
       total_obligation, predecessor_piid, data_source)
     VALUES ('not-a-followon', 'NF-1', 'ACME TEST CO', 'DoD', 'MD', 0, 'PAR-A', 'usaspending')`);
  for (const [id, d] of Object.entries(DATES)) {
    if (d.start) await db.query('UPDATE recompete_opportunities SET period_of_performance_start = $1 WHERE contract_id = $2', [d.start, id]);
    if (d.end) await db.query('UPDATE recompete_opportunities SET period_of_performance_current_end = $1 WHERE contract_id = $2', [d.end, id]);
  }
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
const section = (rows: Row[], name: string, src?: string) =>
  rows.filter((r) => r.section === name && (src === undefined || r.data_source === src));
const flags = async () =>
  Object.fromEntries((await db.query<{ contract_id: string; quality_flag: string | null }>(
    'SELECT contract_id, quality_flag FROM recompete_opportunities ORDER BY contract_id')).rows.map((r) => [r.contract_id, r.quality_flag]));
const FO = 'usaspending_followon';
const SY = 'usaspending-sync';

describe('follow-on bad-rows read script (real SQL, real table DDL)', () => {
  it('scopes to the two data sources with a predecessor, and counts each separately and together', async () => {
    const rows = await run(READ_SQL);
    const n = (s: string, src: string, reason: string) => Number(section(rows, s, src).find((r) => r.reason === reason)?.n);
    expect(n('population', FO, 'followon_rows')).toBe(FOLLOWONS.length);
    expect(n('population', SY, 'followon_rows')).toBe(SYNC.length); // not s-nopred, not s-idv
    expect(n('population', 'ALL', 'followon_rows')).toBe(FOLLOWONS.length + SYNC.length);
    const ids = new Set(section(rows, 'rows').map((r) => r.contract_id));
    for (const id of ['s-nopred', 's-idv', 'not-a-followon']) expect(ids.has(id)).toBe(false);
    expect(section(rows, 'rows').find((r) => r.contract_id === 's-flag')?.data_source).toBe(SY);
    expect(section(rows, 'rows').find((r) => r.contract_id === 'f-ns-null')?.data_source).toBe(FO);
  });

  it('counts the union once, not the sum of the buckets, per source and in total', async () => {
    const rows = await run(READ_SQL);
    const n = (s: string, src: string, reason: string) => Number(section(rows, s, src).find((r) => r.reason === reason)?.n);
    // f-ns-null, f-ns-expired, f-both-null, f-ns-pending, f-cross, f-other-flag, f-shared-ok, f-shared-wrong, f-conflict
    expect(n('bucket', FO, 'name_state')).toBe(9);
    expect(n('bucket', FO, 'zero')).toBe(3); // f-both-null, f-zero-null, f-zero-expired
    expect(n('union', FO, 'distinct_bad_rows')).toBe(11); // 9 + 3 - 1 overlap
    expect(n('bucket', SY, 'name_state')).toBe(3); // s-flag, s-expired, s-cross
    expect(n('bucket', SY, 'zero')).toBe(0);
    expect(n('union', SY, 'distinct_bad_rows')).toBe(3);
    expect(n('bucket', 'ALL', 'name_state')).toBe(12);
    expect(n('union', 'ALL', 'distinct_bad_rows')).toBe(14);
    expect(section(rows, 'rows')).toHaveLength(14);
    expect(new Set(section(rows, 'rows').map((r) => r.contract_id)).size).toBe(14);
  });

  it('splits by reason and by quality_flag (null shown as a label)', async () => {
    const rows = await run(READ_SQL);
    const by = (s: string, src: string, key: 'reason' | 'quality_flag') =>
      Object.fromEntries(section(rows, s, src).map((r) => [r[key], Number(r.n)]));
    expect(by('by_reason', FO, 'reason')).toEqual({ name_state_only: 8, zero_only: 2, both: 1 });
    expect(by('by_reason', SY, 'reason')).toEqual({ name_state_only: 3 });
    expect(by('by_reason', 'ALL', 'reason')).toEqual({ name_state_only: 11, zero_only: 2, both: 1 });
    expect(by('by_flag', FO, 'quality_flag')).toEqual({
      '(null)': 7, expired: 2, expired_followon_pending_1: 1, placeholder_value: 1,
    });
    expect(by('by_flag', SY, 'quality_flag')).toEqual({ '(null)': 2, expired: 1 });
    expect(section(rows, 'by_reason_flag', 'ALL').reduce((s, r) => s + Number(r.n), 0)).toBe(14);
  });

  it('assigns each row one disposition: flag, already_hidden, verify_parent or verify_source', async () => {
    const rows = await run(READ_SQL);
    const disp = Object.fromEntries(section(rows, 'rows').map((r) => [r.contract_id, r.disposition]));
    expect(disp).toEqual({
      'f-ns-null': 'flag', 'f-both-null': 'flag', 'f-shared-ok': 'flag',
      'f-cross': 'verify_parent', 'f-shared-wrong': 'verify_parent', 'f-conflict': 'verify_parent',
      'f-ns-expired': 'already_hidden', 'f-ns-pending': 'already_hidden', 'f-other-flag': 'already_hidden', 'f-zero-expired': 'already_hidden',
      'f-zero-null': 'verify_source',
      's-flag': 'flag', 's-cross': 'verify_parent', 's-expired': 'already_hidden',
    });
    const byDisp = (src: string) => Object.fromEntries(section(rows, 'by_disposition', src).map((r) => [r.disposition, Number(r.n)]));
    expect(byDisp(SY)).toEqual({ flag: 1, verify_parent: 1, already_hidden: 1 });
    expect(byDisp('ALL')).toEqual({ flag: 4, verify_parent: 4, already_hidden: 5, verify_source: 1 });
  });

  it('excludes clean rows, real losses, unknown state, unknown amount, orphan rows and non-follow-on rows', async () => {
    const ids = new Set(section(await run(READ_SQL), 'rows').map((r) => r.contract_id));
    for (const id of ['f-clean', 'f-lost', 'f-nullstate', 'f-nullamt', 'f-noparent', 'not-a-followon', 's-clean']) expect(ids.has(id)).toBe(false);
  });

  it('identifies the parent by PIID plus agency: a shared PIID string does not decide the flag', async () => {
    const rows = await run(READ_SQL);
    const row = (id: string) => section(rows, 'rows').find((r) => r.contract_id === id);
    expect(row('f-shared-ok')?.parent_match).toBe('same_agency');
    expect(row('f-shared-ok')?.piid_in_multiple_agencies).toBe(true);
    expect(row('f-shared-wrong')?.parent_match).toBe('cross_agency_only');
    expect(row('f-shared-wrong')?.disposition).toBe('verify_parent');
    expect(row('f-cross')?.parent_match).toBe('cross_agency_only');
    expect(row('f-cross')?.piid_in_multiple_agencies).toBe(false);
    expect(row('f-conflict')?.parent_match).toBe('same_agency_conflict');
    expect(row('s-flag')?.parent_match).toBe('same_agency');
    expect(row('s-cross')?.parent_match).toBe('cross_agency_only');
    const byMatch = (src: string) => Object.fromEntries(section(rows, 'by_parent_match', src).map((r) => [r.parent_match, Number(r.n)]));
    expect(byMatch(FO)).toEqual({ same_agency: 6, cross_agency_only: 2, same_agency_conflict: 1 });
    expect(byMatch(SY)).toEqual({ same_agency: 2, cross_agency_only: 1 });
    expect(byMatch('ALL')).toEqual({ same_agency: 8, cross_agency_only: 3, same_agency_conflict: 1 });
    expect(Number(section(rows, 'name_state_piid_in_multiple_agencies', FO)[0].n)).toBe(2);
  });

  it('a zero amount does not override an unconfirmed parent', async () => {
    await db.query(`UPDATE recompete_opportunities SET total_obligation = 0 WHERE contract_id = 'f-shared-wrong'`);
    const rows = await run(READ_SQL);
    const r = section(rows, 'rows').find((x) => x.contract_id === 'f-shared-wrong');
    expect(r?.reason).toBe('both');
    expect(r?.disposition).toBe('verify_parent');
  });

  it('reports early_start_90d from the same-agency parents that have an end date', async () => {
    const rows = await run(READ_SQL);
    const early = (id: string) => section(rows, 'rows').find((r) => r.contract_id === id)?.early_start_90d;
    expect(early('s-flag')).toBe('early'); // 151 days
    expect(early('s-expired')).toBe('not_early'); // 28 days
    expect(early('f-conflict')).toBe('ambiguous'); // one dated parent qualifies, the other does not
    expect(early('s-cross')).toBe('unknown'); // no same-agency parent
    expect(early('f-ns-null')).toBe('unknown'); // same-agency parent has no end date
    const pop = (src: string) => Object.fromEntries(section(rows, 'early_start_90d_population', src).map((r) => [r.early_start_90d, Number(r.n)]));
    // s-clean starts exactly 90 days before its parent ends: not early (strictly more than 90 days).
    expect(pop(SY)).toEqual({ early: 1, not_early: 2, unknown: 1 });
    expect(pop(FO)).toEqual({ ambiguous: 1, unknown: 15 });
    expect(pop('ALL')).toEqual({ early: 1, ambiguous: 1, not_early: 2, unknown: 16 });
    const inUnion = Object.fromEntries(section(rows, 'early_start_90d_in_union', 'ALL').map((r) => [r.early_start_90d, Number(r.n)]));
    expect(inUnion).toEqual({ early: 1, ambiguous: 1, not_early: 1, unknown: 11 });
  });

  it('early_start_90d is informational: removing every date changes no union count and no disposition', async () => {
    const informational = (rows: Row[]) => rows.filter((r) => ['population', 'bucket', 'union', 'by_reason', 'by_flag', 'by_reason_flag', 'by_disposition', 'by_parent_match'].includes(String(r.section)))
      .map((r) => JSON.stringify([r.section, r.data_source, r.reason, r.disposition, r.quality_flag, r.n, r.parent_match]));
    const withDates = informational(await run(READ_SQL));
    await db.query('UPDATE recompete_opportunities SET period_of_performance_start = NULL, period_of_performance_current_end = NULL');
    const rows = await run(READ_SQL);
    expect(informational(rows)).toEqual(withDates);
    expect(section(rows, 'early_start_90d_population', 'ALL').every((r) => r.early_start_90d === 'unknown')).toBe(true);
    const flagRows = section(rows, 'rows').filter((r) => r.disposition === 'flag').map((r) => r.contract_id).sort();
    expect(flagRows).toEqual(['f-both-null', 'f-ns-null', 'f-shared-ok', 's-flag']);
  });

  it('outputs identifiers and reason codes only, and writes nothing', async () => {
    const before = await flags();
    const rows = await run(READ_SQL);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['contract_id', 'data_source', 'disposition', 'early_start_90d', 'n', 'parent_match', 'piid', 'piid_in_multiple_agencies', 'pre_fix_capture', 'quality_flag', 'reason', 'section']);
    expect(JSON.stringify(rows)).not.toMatch(/TEST CO/i);
    expect(await flags()).toEqual(before);
  });
});

const WOULD_FLAG = ['f-both-null', 'f-ns-null', 'f-shared-ok', 's-flag'];

describe('follow-on quarantine dry run (real SQL, real table DDL)', () => {
  it('reports the rows it would flag, per source, and leaves every row unchanged', async () => {
    const before = await flags();
    const rows = await run(FIX_SQL);
    const n = (s: string, src: string) => Number(section(rows, s, src)[0]?.n);
    expect(n('would_flag_total', FO)).toBe(3);
    expect(n('would_flag_total', SY)).toBe(1);
    expect(n('would_flag_total', 'ALL')).toBe(4);
    expect(section(rows, 'would_flag_row').map((r) => r.contract_id).sort()).toEqual(WOULD_FLAG);
    expect(Object.fromEntries(section(rows, 'would_flag_by_reason', 'ALL').map((r) => [r.reason, Number(r.n)]))).toEqual({ both: 1, name_state_only: 3 });
    expect(n('not_changed_already_hidden', 'ALL')).toBe(5);
    expect(n('not_changed_verify_parent', 'ALL')).toBe(4);
    expect(n('not_changed_verify_source', 'ALL')).toBe(1);
    expect(await flags()).toEqual(before);
  });

  it('reconciles: would flag + verify_parent = the live rows of the original PIID-only name/state bucket', async () => {
    const rows = await run(FIX_SQL);
    for (const src of [FO, SY, 'ALL']) {
      const n = (s: string) => Number(section(rows, s, src)[0].n);
      expect(n('would_flag_total') + n('not_changed_verify_parent')).toBe(n('null_flag_name_state_candidates'));
    }
    expect(Number(section(rows, 'null_flag_name_state_candidates', 'ALL')[0].n)).toBe(8);
  });

  it('does not flag a row whose only evidence is another agency\'s row with the same PIID', async () => {
    const wouldFlag = section(await run(FIX_SQL), 'would_flag_row').map((r) => r.contract_id);
    for (const id of ['f-shared-wrong', 'f-cross', 'f-conflict', 's-cross']) expect(wouldFlag).not.toContain(id);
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

  it('inside its transaction the update touches only quality_flag on unflagged follow-on links of the two sources', async () => {
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const inTx = await flags();
    await db.exec('ROLLBACK');
    const changed = Object.entries(inTx).filter(([, v]) => v === 'followon_state_mismatch').map(([k]) => k).sort();
    expect(changed).toEqual(WOULD_FLAG);
    expect(inTx['f-ns-expired']).toBe('expired');
    expect(inTx['s-expired']).toBe('expired');
    expect(inTx['f-ns-pending']).toBe('expired_followon_pending_1');
    expect(inTx['f-other-flag']).toBe('placeholder_value');
    expect(inTx['f-zero-null']).toBeNull();
    expect(inTx['f-shared-wrong']).toBeNull();
    expect(inTx['s-cross']).toBeNull();
    expect(inTx['s-nopred']).toBeNull(); // no predecessor_piid
    expect(inTx['s-idv']).toBeNull(); // usaspending-sync-idv is not in scope
    expect(inTx['not-a-followon']).toBeNull();
    expect(inTx['f-clean']).toBeNull();
    expect((await flags())['f-ns-null']).toBeNull();
  });

  it('the proposed flag hides the rows from the surfaces that filter quality_flag IS NULL', async () => {
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const live = (await db.query<{ contract_id: string }>(
      `SELECT contract_id FROM recompete_opportunities WHERE quality_flag IS NULL`)).rows.map((r) => r.contract_id);
    await db.exec('ROLLBACK');
    for (const id of WOULD_FLAG) expect(live).not.toContain(id);
    for (const id of ['f-zero-null', 'f-clean', 'f-lost', 'f-cross', 'f-shared-wrong', 'f-conflict', 's-cross', 's-clean']) expect(live).toContain(id);
  });
});
