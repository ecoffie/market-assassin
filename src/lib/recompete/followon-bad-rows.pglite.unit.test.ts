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
  ['f-ns-null', 'FO-1', 'acme test co ', 'DoD', 'MD', 500, 'PAR-A', null], // name/state (informational), live
  ['f-ns-expired', 'FO-2', 'ACME TEST CO', 'DoD', 'MD', 500, 'PAR-A', 'expired'], // name/state (informational), hidden
  ['f-both-null', 'FO-3', 'BETA TEST CO', 'DoD', 'OK', 0, 'PAR-B', null], // zero + informational name/state, live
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
  ['f-shared-ok', 'FO-14', 'SIGMA TEST CO', 'DoD', 'MD', 500, 'PAR-S', null], // shared PIID, DoD parent differs in state
  ['f-shared-wrong', 'FO-15', 'OMEGA TEST CO', 'DoD', 'CO', 500, 'PAR-W', null], // shared PIID, DoD parent matches
  ['f-conflict', 'FO-16', 'KAPPA TEST CO', 'DoD', 'TN', 500, 'PAR-K', null], // DoD parents disagree
];
// The same shape, written by the general USAspending sync (data_source usaspending-sync).
const SYNC: F[] = [
  ['s-flag', 'SY-1', 'THETA TEST CO', 'DoD', 'MD', 500, 'PAR-T', null], // same-agency parent differs in state (informational)
  ['s-expired', 'SY-2', 'THETA TEST CO', 'DoD', 'MD', 500, 'PAR-T', 'expired'], // already hidden
  ['s-cross', 'SY-3', 'UPSILON TEST CO', 'DoD', 'AZ', 500, 'PAR-U', null], // only parent is at another agency
  ['s-clean', 'SY-4', 'THETA TEST CO', 'DoD', 'VA', 500, 'PAR-T', null], // same name, same state
];
// Not in the population: no predecessor_piid, and the IDV flavour of the sync. Both carry a name/state mismatch and $0.
const OUT_OF_SCOPE: Array<[string, string, string | null]> = [
  ['s-nopred', 'SY-5', null],
  ['s-idv', 'SY-6', 'PAR-T'],
];
// Dates for the early_start_90d column, all well outside the 120-day window of the clock audit.
const DATES = {
  'p-b': { end: '2026-03-01' },
  'p-t': { end: '2026-03-01' },
  'p-k1': { end: '2026-03-01' },
  'p-k2': { end: '2026-01-01' },
  'f-both-null': { start: '2025-10-01' }, // 151 days before p-b ends: early (in union because is_zero)
  's-flag': { start: '2025-10-01' }, // 151 days before p-t ends: early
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
  });

  it('includes only zero-obligation rows in the actionable union; name_state rows are informational-only', async () => {
    const rows = await run(READ_SQL);
    const n = (s: string, src: string, reason: string) => Number(section(rows, s, src).find((r) => r.reason === reason)?.n);
    expect(n('bucket', FO, 'zero')).toBe(3); // f-both-null, f-zero-null, f-zero-expired
    expect(n('union', FO, 'distinct_bad_rows')).toBe(3);
    expect(n('bucket', SY, 'zero')).toBe(0);
    expect(n('union', SY, 'distinct_bad_rows')).toBe(0);
    expect(n('bucket', 'ALL', 'zero')).toBe(3);
    expect(n('union', 'ALL', 'distinct_bad_rows')).toBe(3);
    expect(section(rows, 'rows').map((r) => r.contract_id).sort()).toEqual(['f-both-null', 'f-zero-expired', 'f-zero-null']);
  });

  it('splits actionable rows by reason, quality_flag, and disposition (no flag or verify_parent)', async () => {
    const rows = await run(READ_SQL);
    const by = (s: string, src: string, key: 'reason' | 'quality_flag' | 'disposition') =>
      Object.fromEntries(section(rows, s, src).map((r) => [r[key], Number(r.n)]));
    expect(by('by_reason', FO, 'reason')).toEqual({ zero_only: 3 });
    expect(by('by_reason', SY, 'reason')).toEqual({});
    expect(by('by_flag', FO, 'quality_flag')).toEqual({ '(null)': 2, expired: 1 });
    expect(by('by_disposition', FO, 'disposition')).toEqual({ verify_source: 2, already_hidden: 1 });
    expect(by('by_disposition', 'ALL', 'disposition')).toEqual({ verify_source: 2, already_hidden: 1 });
    const disp = Object.fromEntries(section(rows, 'rows').map((r) => [r.contract_id, r.disposition]));
    expect(disp).toEqual({
      'f-both-null': 'verify_source',
      'f-zero-null': 'verify_source',
      'f-zero-expired': 'already_hidden',
    });
  });

  it('reports name_state and parent_match across the full population as informational-only sections', async () => {
    const rows = await run(READ_SQL);
    const byMatch = (src: string) =>
      Object.fromEntries(section(rows, 'name_state_by_parent_match', src).map((r) => [r.parent_match, Number(r.n)]));
    expect(byMatch(FO)).toEqual({ same_agency: 6, cross_agency_only: 2, same_agency_conflict: 1 });
    expect(byMatch(SY)).toEqual({ same_agency: 2, cross_agency_only: 1 });
    expect(byMatch('ALL')).toEqual({ same_agency: 8, cross_agency_only: 3, same_agency_conflict: 1 });
    expect(Number(section(rows, 'name_state_piid_in_multiple_agencies', FO)[0].n)).toBe(2);
    const nsTrueTotal = (src: string) =>
      section(rows, 'name_state_population', src).filter((r) => r.name_state === true).reduce((s, r) => s + Number(r.n), 0);
    expect(nsTrueTotal(FO)).toBe(9);
    expect(nsTrueTotal(SY)).toBe(3);
    expect(nsTrueTotal('ALL')).toBe(12);
    // Informational name_state & parent_match columns still travel on union rows
    const bothRow = section(rows, 'rows').find((r) => r.contract_id === 'f-both-null');
    expect(bothRow?.name_state).toBe(true);
    expect(bothRow?.parent_match).toBe('same_agency');
    expect(bothRow?.disposition).toBe('verify_source');
  });

  it('name_state is informational: removing every state changes no union count and no disposition', async () => {
    const actionable = (rows: Row[]) =>
      rows.filter((r) => ['population', 'bucket', 'union', 'by_reason', 'by_flag', 'by_reason_flag', 'by_disposition'].includes(String(r.section)))
        .map((r) => JSON.stringify([r.section, r.data_source, r.reason, r.disposition, r.quality_flag, r.n]));
    const withStates = actionable(await run(READ_SQL));
    await db.query('UPDATE recompete_opportunities SET place_of_performance_state = NULL');
    const rows = await run(READ_SQL);
    expect(actionable(rows)).toEqual(withStates);
    expect(section(rows, 'name_state_by_parent_match', 'ALL')).toEqual([]);
    expect(section(rows, 'rows').filter((r) => r.disposition === 'flag')).toEqual([]);
  });

  it('reports early_start_90d from same-agency parents and keeps it informational-only', async () => {
    const rows = await run(READ_SQL);
    const pop = (src: string) =>
      Object.fromEntries(section(rows, 'early_start_90d_population', src).map((r) => [r.early_start_90d, Number(r.n)]));
    expect(pop(SY)).toEqual({ early: 1, not_early: 2, unknown: 1 });
    expect(pop(FO)).toEqual({ early: 1, ambiguous: 1, unknown: 14 });
    expect(pop('ALL')).toEqual({ early: 2, ambiguous: 1, not_early: 2, unknown: 15 });
    const inUnion = Object.fromEntries(section(rows, 'early_start_90d_in_union', 'ALL').map((r) => [r.early_start_90d, Number(r.n)]));
    expect(inUnion).toEqual({ early: 1, unknown: 2 });

    const actionable = (rs: Row[]) =>
      rs.filter((r) => ['population', 'bucket', 'union', 'by_reason', 'by_flag', 'by_reason_flag', 'by_disposition', 'name_state_by_parent_match'].includes(String(r.section)))
        .map((r) => JSON.stringify([r.section, r.data_source, r.reason, r.disposition, r.quality_flag, r.n, r.parent_match]));
    const withDates = actionable(rows);
    await db.query('UPDATE recompete_opportunities SET period_of_performance_start = NULL, period_of_performance_current_end = NULL');
    const noDates = await run(READ_SQL);
    expect(actionable(noDates)).toEqual(withDates);
    expect(section(noDates, 'early_start_90d_population', 'ALL').every((r) => r.early_start_90d === 'unknown')).toBe(true);
  });

  it('outputs identifiers and reason codes only, and writes nothing', async () => {
    const before = await flags();
    const rows = await run(READ_SQL);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['contract_id', 'data_source', 'disposition', 'early_start_90d', 'n', 'name_state', 'parent_match', 'piid', 'piid_in_multiple_agencies', 'pre_fix_capture', 'quality_flag', 'reason', 'section']);
    expect(JSON.stringify(rows)).not.toMatch(/TEST CO/i);
    expect(await flags()).toEqual(before);
  });
});

describe('follow-on quarantine dry run (real SQL, real table DDL)', () => {
  it('flags 0 rows for both writers under the decision rule and leaves every row unchanged', async () => {
    const before = await flags();
    const rows = await run(FIX_SQL);
    const n = (s: string, src: string) => Number(section(rows, s, src)[0]?.n);
    expect(n('would_flag_total', FO)).toBe(0);
    expect(n('would_flag_total', SY)).toBe(0);
    expect(n('would_flag_total', 'ALL')).toBe(0);
    expect(section(rows, 'would_flag_row')).toEqual([]);
    expect(section(rows, 'would_flag_by_reason')).toEqual([]);
    expect(n('informational_name_state_same_agency_live', FO)).toBe(3); // f-ns-null, f-both-null, f-shared-ok
    expect(n('informational_name_state_same_agency_live', SY)).toBe(1); // s-flag
    expect(n('informational_name_state_same_agency_live', 'ALL')).toBe(4);
    expect(n('informational_name_state_unconfirmed_parent_live', FO)).toBe(3); // f-cross, f-shared-wrong, f-conflict
    expect(n('informational_name_state_unconfirmed_parent_live', SY)).toBe(1); // s-cross
    expect(n('informational_name_state_unconfirmed_parent_live', 'ALL')).toBe(4);
    expect(n('not_changed_already_hidden', FO)).toBe(1); // f-zero-expired
    expect(n('not_changed_already_hidden', SY)).toBe(0);
    expect(n('not_changed_verify_source', FO)).toBe(2); // f-both-null, f-zero-null
    expect(n('not_changed_verify_source', SY)).toBe(0);
    expect(await flags()).toEqual(before);
  });

  it('reconciles: informational same_agency + unconfirmed_parent = informational_name_state_live', async () => {
    const rows = await run(FIX_SQL);
    for (const src of [FO, SY, 'ALL']) {
      const n = (s: string) => Number(section(rows, s, src)[0].n);
      expect(n('informational_name_state_same_agency_live') + n('informational_name_state_unconfirmed_parent_live'))
        .toBe(n('informational_name_state_live'));
    }
    expect(Number(section(rows, 'informational_name_state_live', 'ALL')[0].n)).toBe(8);
  });

  it('is rolled back: a second run sees the same rows', async () => {
    const first = await run(FIX_SQL);
    const second = await run(FIX_SQL);
    expect(second).toEqual(first);
  });

  it('would change exactly the rows the read script marks disposition = flag (both empty)', async () => {
    const flagged = section(await run(READ_SQL), 'rows').filter((r) => r.disposition === 'flag').map((r) => r.contract_id).sort();
    const wouldChange = section(await run(FIX_SQL), 'would_flag_row').map((r) => r.contract_id).sort();
    expect(wouldChange).toEqual(flagged);
    expect(wouldChange).toEqual([]);
  });

  it('inside its transaction the update touches 0 rows and preserves every quality_flag', async () => {
    const before = await flags();
    const body = FIX_SQL.replace(/^--.*$/gm, '').replace(/ROLLBACK;\s*$/, '');
    await db.exec(body);
    const inTx = await flags();
    await db.exec('ROLLBACK');
    expect(inTx).toEqual(before);
  });
});
