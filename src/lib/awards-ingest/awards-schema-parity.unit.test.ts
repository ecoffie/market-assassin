/**
 * Awards schema PARITY — every writer of `usaspending.awards` agrees with awards-schema.ts.
 *
 * Hermetic: reads the SQL files from the repo and builds the MERGE in memory. No BigQuery.
 *
 * Why: `build-derived.sql` step 1 is `CREATE OR REPLACE TABLE awards AS SELECT …`. A column the
 * DDL adds but the rebuild does not select is silently DROPPED (with its data) the next time the
 * rebuild runs. These assertions make every writer derive from ONE list, so adding a column to
 * one place without the others fails CI instead of erasing production data.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AWARD_TERMS_COLUMNS,
  AWARDS_COLUMNS,
  AWARDS_LEGACY_COLUMNS,
  awardCeilingSql,
  awardTermsSelectExpr,
  classifyAwardsSchema,
  COMPETITION_COLUMNS,
  competitionSelectExpr,
  IDV_IDENTITY_COLUMNS,
  IDV_IDENTITY_REQUIRED,
  idvIdentitySelectExpr,
  MERGE_EXEMPT,
  mergeColumns,
  rebuildSelectExpr,
} from './awards-schema';
import { buildAwardsMergeSql, resolveAwardTermsColumnsMode, resolveCompetitionColumnsMode, resolveIdvIdentityColumnsMode } from './merge-sql';

const ROOT = join(__dirname, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const BUILD_DERIVED = 'scripts/usaspending-ingest/build-derived.sql';
const DDL_01 = 'tasks/idv-vehicle-foundation/01-ddl-add-columns.sql';
const BACKFILL_02 = 'tasks/idv-vehicle-foundation/02-backfill-from-current-staging.sql';
const ROLLBACK_99 = 'tasks/idv-vehicle-foundation/99-rollback.sql';

const targets = (cols: readonly { target: string }[]) => cols.map((c) => c.target);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const IDV = targets(IDV_IDENTITY_COLUMNS);
const COMP = targets(COMPETITION_COLUMNS);
const TERMS = targets(AWARD_TERMS_COLUMNS);
const ALL = targets(AWARDS_COLUMNS);
const MERGE_ALL = ALL.filter((c) => !MERGE_EXEMPT.has(c));
/** The MERGE with IDV and competition on, award terms off: legacy 41 + IDV 7 + competition 9 = 57. */
const MERGE_THROUGH_COMP = MERGE_ALL.filter((c) => !TERMS.includes(c));
/** The MERGE with IDV on and competition off: legacy 41 + IDV 7 = 48. */
const MERGE_THROUGH_IDV = MERGE_THROUGH_COMP.filter((c) => !COMP.includes(c));

const mergeBase = {
  awardsTable: '`market-assasin.usaspending.awards`',
  stagingFq: 'market-assasin.usaspending.awards_ingest_staging',
  identity: { kind: 'located', fiscalYears: [2026] } as const,
};

/**
 * The pre-refactor goldens were captured with the date-bounded identity (A1 defect). Everything
 * except that ONE line must stay byte-equal; the ON line must appear exactly once in each golden.
 */
const LEGACY_ON = /ON T\.txn_id = S\.txn_id AND T\.action_date >= DATE_SUB\(DATE\('\d{4}-\d{2}-\d{2}'\), INTERVAL 2 DAY\)/g;
function withIdentityOn(golden: string, on: string): string {
  expect(golden.match(LEGACY_ON) ?? []).toHaveLength(1);
  return golden.replace(LEGACY_ON, `ON ${on}`);
}

/** Step-1 SELECT of build-derived.sql → [{ alias, expr (as written, trimmed, no trailing comma) }]. */
function rebuildProjection(sql: string): Array<{ alias: string; expr: string; raw: string }> {
  const start = sql.indexOf('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`');
  expect(start, 'build-derived.sql step 1 (CREATE OR REPLACE TABLE awards) not found').toBeGreaterThan(-1);
  const selectAt = sql.indexOf('\nSELECT\n', start);
  const fromAt = sql.indexOf('\nFROM `market-assasin.usaspending.awards_raw`', selectAt);
  expect(selectAt).toBeGreaterThan(start);
  expect(fromAt).toBeGreaterThan(selectAt);
  return sql
    .slice(selectAt + '\nSELECT\n'.length, fromAt)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--'))
    .map((l) => l.replace(/,$/, ''))
    .map((raw) => {
      const m = raw.match(/^(.*\S)\s+AS\s+(\w+)$/);
      expect(m, `unparseable projection line: ${raw}`).not.toBeNull();
      return { alias: m![2], expr: `${norm(m![1])} AS ${m![2]}`, raw };
    });
}

/** The ASSERT NOT EXISTS … NOT IN (…) list at the top of build-derived.sql. */
function rebuildGuardList(sql: string): string[] {
  const m = sql.match(/ASSERT NOT EXISTS \([\s\S]*?INFORMATION_SCHEMA\.COLUMNS`[\s\S]*?table_name = 'awards'[\s\S]*?column_name NOT IN \(([\s\S]*?)\)\s*\)\s*AS '/);
  expect(m, 'destructive-rebuild guard (ASSERT NOT EXISTS … NOT IN) not found in build-derived.sql').not.toBeNull();
  return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

function mergeParts(sql: string) {
  const sel = sql.slice(sql.indexOf('SELECT'), sql.indexOf('FROM `'));
  const selectAliases = [...sel.matchAll(/ AS (\w+)(?:,|\s*$)/g)].map((m) => m[1]);
  const upd = sql.slice(sql.indexOf('UPDATE SET'), sql.indexOf('WHEN NOT MATCHED'));
  const updateTargets = [...upd.matchAll(/(\w+)=S\.(\w+)/g)].map((m) => {
    expect(m[1]).toBe(m[2]);
    return m[1];
  });
  const ins = sql.match(/INSERT \(([\s\S]*?)\) VALUES \(([\s\S]*?)\)\s*$/);
  expect(ins).not.toBeNull();
  const insertCols = ins![1].split(',').map((s) => s.trim());
  const insertVals = ins![2].split(',').map((s) => s.trim());
  return { selectAliases, updateTargets, insertCols, insertVals, selectText: sel };
}

describe('canonical awards schema', () => {
  it('is 51 live legacy columns + 7 IDV identity + 9 competition + 5 award terms = 72, no duplicates', () => {
    expect(AWARDS_LEGACY_COLUMNS).toHaveLength(51);
    expect(IDV_IDENTITY_COLUMNS).toHaveLength(7);
    expect(COMPETITION_COLUMNS).toHaveLength(9);
    expect(AWARD_TERMS_COLUMNS).toHaveLength(5);
    expect(AWARDS_COLUMNS).toHaveLength(72);
    expect(new Set(ALL).size).toBe(72);
    expect(targets(AWARDS_COLUMNS.slice(51, 58))).toEqual(IDV);
    expect(targets(AWARDS_COLUMNS.slice(58, 67))).toEqual(COMP);
    expect(targets(AWARDS_COLUMNS.slice(67))).toEqual(TERMS);
    // number_of_offers_received is the one INT64 among the competition columns.
    expect(COMPETITION_COLUMNS.filter((c) => c.type !== 'STRING').map((c) => c.target)).toEqual(['number_of_offers_received']);
    // ordering_period_end_date is the one DATE among the identity columns.
    expect(IDV_IDENTITY_COLUMNS.find((c) => c.target === 'ordering_period_end_date')?.type).toBe('DATE');
  });

  it('the 51 legacy columns == the recorded LIVE schema (names, order, data types)', () => {
    const live = JSON.parse(read('tasks/awards-schema-protection/live-schema-2026-09-23.json')) as {
      column_count: number; partition_by: string; cluster_by: string;
      columns: Array<{ ordinal_position: number; name: string; data_type: string }>;
    };
    expect(live.column_count).toBe(51);
    expect(live.columns.map((c) => [c.name, c.data_type]))
      .toEqual(AWARDS_LEGACY_COLUMNS.map((c) => [c.target, c.type]));
    expect(live.columns.map((c) => c.ordinal_position)).toEqual(AWARDS_LEGACY_COLUMNS.map((_, i) => i + 1));
    expect(live.partition_by).toBe('PARTITION BY RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2030, 1))');
    expect(live.cluster_by).toBe('CLUSTER BY recipient_uei, recipient_name');
  });

  it('MERGE_EXEMPT is exactly the 10 FFATA exec_* columns (absent from the bulk CSV)', () => {
    expect([...MERGE_EXEMPT].sort()).toEqual(ALL.filter((c) => c.startsWith('exec_')).sort());
    expect(MERGE_EXEMPT.size).toBe(10);
  });

  it('IDV_IDENTITY_REQUIRED is false until the production DDL lands (flip in the NEXT commit)', () => {
    expect(IDV_IDENTITY_REQUIRED).toBe(false);
  });
});

describe('build-derived.sql (full rebuild) == AWARDS_COLUMNS', () => {
  const sql = read(BUILD_DERIVED);
  const proj = rebuildProjection(sql);

  it('step-1 aliases are AWARDS_COLUMNS, in order', () => {
    expect(proj.map((p) => p.alias)).toEqual(ALL);
  });

  it('each legacy projection types exactly as awards-schema.ts says', () => {
    for (const col of AWARDS_LEGACY_COLUMNS) {
      const p = proj.find((x) => x.alias === col.target)!;
      expect(p.expr, col.target).toBe(norm(rebuildSelectExpr(col)));
    }
  });

  it('the 7 IDV projections are BYTE-EQUAL to the MERGE idvIdentitySelectExpr()', () => {
    for (const col of IDV_IDENTITY_COLUMNS) {
      const p = proj.find((x) => x.alias === col.target)!;
      expect(p.raw).toBe(idvIdentitySelectExpr(col));
    }
  });

  it('the destructive-rebuild guard NOT IN list == AWARDS_COLUMNS (and runs before the CREATE)', () => {
    expect(rebuildGuardList(sql)).toEqual(ALL);
    const marker = sql.indexOf('-- awards-schema-guard: v1');
    const guard = sql.indexOf('ASSERT NOT EXISTS');
    const create = sql.indexOf('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`');
    expect(marker).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(marker);
    expect(create).toBeGreaterThan(guard);
  });

  it('the stale-archive guard refuses an awards_raw older than awards, before the CREATE', () => {
    const stale = sql.indexOf('SELECT MAX(action_date) FROM `market-assasin.usaspending.awards`');
    const raw = sql.indexOf("SELECT MAX(SAFE.PARSE_DATE('%Y-%m-%d', action_date))");
    const create = sql.indexOf('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`');
    expect(stale).toBeGreaterThan(-1);
    expect(raw).toBeGreaterThan(stale);
    expect(create).toBeGreaterThan(raw);
    expect(sql.slice(stale, raw)).toMatch(/\)\s*<=\s*\(\s*$/);
  });

  it('partitioning/clustering in the rebuild match the live table (fiscal_year, not action_date)', () => {
    expect(sql).toContain('PARTITION BY RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2030, 1))');
    expect(sql).toContain('CLUSTER BY recipient_uei, recipient_name');
  });
});

describe('weekly MERGE == AWARDS_COLUMNS − MERGE_EXEMPT', () => {
  it('with IDV on (competition off): SELECT and INSERT == legacy 41 + IDV 7, UPDATE SET == same − txn_id', () => {
    const m = mergeParts(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true }));
    expect(m.selectAliases).toEqual(MERGE_THROUGH_IDV);
    expect(m.insertCols).toEqual(MERGE_THROUGH_IDV);
    expect(m.insertVals).toEqual(MERGE_THROUGH_IDV.map((c) => `S.${c}`));
    expect(m.updateTargets).toEqual(MERGE_THROUGH_IDV.filter((c) => c !== 'txn_id'));
    for (const col of IDV_IDENTITY_COLUMNS) expect(m.selectText).toContain(idvIdentitySelectExpr(col));
    expect(targets(mergeColumns({ idvIdentityColumns: true }))).toEqual(MERGE_THROUGH_IDV);
    for (const c of COMP) expect(m.selectText).not.toContain(c);
  });

  it('with IDV and competition on: SELECT and INSERT == all 67 − exec_*, UPDATE SET == same − txn_id', () => {
    const m = mergeParts(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true, competitionColumns: true }));
    expect(m.selectAliases).toEqual(MERGE_THROUGH_COMP);
    expect(m.insertCols).toEqual(MERGE_THROUGH_COMP);
    expect(m.updateTargets).toEqual(MERGE_THROUGH_COMP.filter((c) => c !== 'txn_id'));
    for (const col of COMPETITION_COLUMNS) expect(m.selectText).toContain(competitionSelectExpr(col));
    expect(targets(mergeColumns({ idvIdentityColumns: true, competitionColumns: true }))).toEqual(MERGE_THROUGH_COMP);
    for (const c of TERMS) expect(m.selectText).not.toContain(` AS ${c}`);
    // Unknown is never zero: offers is SAFE_CAST from the string field, never COALESCEd.
    expect(m.selectText).not.toMatch(/COALESCE\([^)]*number_of_offers_received/);
  });

  it('with every group on: SELECT and INSERT == all 72 − exec_*, award terms typed, empty → NULL', () => {
    const m = mergeParts(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true, competitionColumns: true, awardTermsColumns: true }));
    expect(m.selectAliases).toEqual(MERGE_ALL);
    expect(m.insertCols).toEqual(MERGE_ALL);
    expect(m.updateTargets).toEqual(MERGE_ALL.filter((c) => c !== 'txn_id'));
    for (const col of AWARD_TERMS_COLUMNS) expect(m.selectText).toContain(awardTermsSelectExpr(col));
    expect(m.selectText).toContain("SAFE_CAST(NULLIF(base_and_all_options_value, '') AS FLOAT64) AS base_and_all_options_value");
    expect(m.selectText).toContain("SAFE_CAST(NULLIF(period_of_performance_potential_end_date, '') AS DATE) AS pop_potential_end_date");
    expect(m.selectText).not.toMatch(/COALESCE\([^)]*base_and_all_options_value/);
  });

  it('award terms off is BYTE-IDENTICAL to today\'s statement', () => {
    expect(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true, competitionColumns: true, awardTermsColumns: false }))
      .toBe(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true, competitionColumns: true }));
    expect(buildAwardsMergeSql({ ...mergeBase, awardTermsColumns: false })).toBe(buildAwardsMergeSql(mergeBase));
  });

  it('competition off is BYTE-IDENTICAL to the statement without the option (no drift for today\'s ingest)', () => {
    expect(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true, competitionColumns: false }))
      .toBe(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true }));
    expect(buildAwardsMergeSql({ ...mergeBase, competitionColumns: false })).toBe(buildAwardsMergeSql(mergeBase));
  });

  it('with IDV off: the legacy 41 columns (51 − exec_*), no IDV column anywhere', () => {
    const sql = buildAwardsMergeSql(mergeBase);
    const legacy41 = targets(AWARDS_LEGACY_COLUMNS).filter((c) => !MERGE_EXEMPT.has(c));
    expect(legacy41).toHaveLength(41);
    const m = mergeParts(sql);
    expect(m.selectAliases).toEqual(legacy41);
    expect(m.insertCols).toEqual(legacy41);
    expect(m.updateTargets).toEqual(legacy41.filter((c) => c !== 'txn_id'));
    for (const c of IDV) expect(sql).not.toContain(c);
  });

  it('deriving the MERGE from the schema changed nothing but the identity line: BYTE-equal to both pre-refactor statements', () => {
    const golden = (f: string) => read(`src/lib/awards-ingest/__fixtures__/${f}`);
    const on = 'T.txn_id = S.txn_id AND T.fiscal_year IN (2026)';
    // The statement the scheduled weekly ingest ran (captured by #1658 from origin/main 45e3cfba).
    expect(buildAwardsMergeSql(mergeBase)).toBe(withIdentityOn(golden('merge-sql-pre-1658.golden.sql'), on));
    // #1658's IDV-on statement, captured from its hand-written merge-sql.ts before this refactor.
    expect(buildAwardsMergeSql({ ...mergeBase, idvIdentityColumns: true })).toBe(withIdentityOn(golden('merge-sql-pre-schema-idv.golden.sql'), on));
  });
});

describe('IDV DDL / backfill / rollback == IDV_IDENTITY_COLUMNS', () => {
  it('01-ddl ADD COLUMN names + types == IDV_IDENTITY_COLUMNS, in order', () => {
    const adds = [...read(DDL_01).matchAll(/ADD COLUMN IF NOT EXISTS (\w+) (\w+)/g)].map((m) => ({ target: m[1], type: m[2] }));
    expect(adds).toEqual(IDV_IDENTITY_COLUMNS.map((c) => ({ target: c.target, type: c.type })));
  });

  it('02-backfill SET list == IDV cols, and its projections are byte-equal to idvIdentitySelectExpr()', () => {
    const sql = read(BACKFILL_02);
    const set = sql.slice(sql.indexOf('UPDATE awards T'), sql.indexOf('\nFROM ('));
    const names = [...set.matchAll(/^\s*(\w+)\s*=\s*S\.(\w+),?\s*$/gm)].map((m) => {
      expect(m[1]).toBe(m[2]);
      return m[1];
    });
    expect(names).toEqual(IDV);
    for (const col of IDV_IDENTITY_COLUMNS) expect(sql).toContain(idvIdentitySelectExpr(col));
  });

  it('99-rollback §A DROP list == IDV cols, and EVERY line of the file is commented out', () => {
    const sql = read(ROLLBACK_99);
    const a = sql.slice(sql.indexOf('§A'), sql.indexOf('§B'));
    const drops = [...a.matchAll(/DROP COLUMN IF EXISTS (\w+)/g)].map((m) => m[1]);
    expect(drops).toEqual(IDV);
    const live = sql.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--'));
    expect(live).toEqual([]);
  });
});

describe('competition-column gate (tasks/competition-fields/): mirrors the IDV gate', () => {
  const legacy = AWARDS_LEGACY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const idv = IDV_IDENTITY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const comp = COMPETITION_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  it('none present → absent (MERGE unchanged); all 9 → present', () => {
    expect(resolveCompetitionColumnsMode([...legacy, ...idv])).toBe('absent');
    expect(resolveCompetitionColumnsMode([...legacy, ...idv, ...comp])).toBe('present');
  });
  it('partial → throws (a half-applied DDL is a config error)', () => {
    expect(() => resolveCompetitionColumnsMode([...legacy, ...idv, ...comp.slice(0, 4)])).toThrow();
  });
  it('a STRING number_of_offers_received is refused (type, not just name)', () => {
    const wrong = [...legacy, ...idv, ...comp.map((c) => (c.name === 'number_of_offers_received' ? { ...c, dataType: 'STRING' } : c))];
    expect(() => resolveCompetitionColumnsMode(wrong)).toThrow(/number_of_offers_received/);
  });
  it('required + absent → throws (never silently leaves the columns out once required)', () => {
    expect(() => resolveCompetitionColumnsMode([...legacy, ...idv], { required: true })).toThrow();
    expect(resolveCompetitionColumnsMode([...legacy, ...idv, ...comp], { required: true })).toBe('present');
  });
  it('the IDV gate still accepts a table that also carries the competition columns', () => {
    expect(resolveIdvIdentityColumnsMode([...legacy, ...idv, ...comp])).toBe('present');
  });
});

describe('award-terms gate (tasks/award-terms-fields/): mirrors the competition gate', () => {
  const legacy = AWARDS_LEGACY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const idv = IDV_IDENTITY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const comp = COMPETITION_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const terms = AWARD_TERMS_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  it('none present → absent (MERGE unchanged); all 5 → present', () => {
    expect(resolveAwardTermsColumnsMode([...legacy, ...idv, ...comp])).toBe('absent');
    expect(resolveAwardTermsColumnsMode([...legacy, ...idv, ...comp, ...terms])).toBe('present');
    expect(resolveAwardTermsColumnsMode([...legacy, ...idv, ...terms])).toBe('present');
  });
  it('partial → throws', () => {
    expect(() => resolveAwardTermsColumnsMode([...legacy, ...idv, ...terms.slice(0, 2)])).toThrow(/PARTIAL award-terms/);
  });
  it('a STRING base_and_all_options_value is refused (type, not just name)', () => {
    const wrong = [...legacy, ...idv, ...terms.map((c) => (c.name === 'base_and_all_options_value' ? { ...c, dataType: 'STRING' } : c))];
    expect(() => resolveAwardTermsColumnsMode(wrong)).toThrow(/base_and_all_options_value/);
  });
  it('required + absent → throws', () => {
    expect(() => resolveAwardTermsColumnsMode([...legacy, ...idv], { required: true })).toThrow(/REQUIRED/);
  });
  it('the other gates still accept a table that also carries the award-terms columns', () => {
    expect(resolveIdvIdentityColumnsMode([...legacy, ...idv, ...terms])).toBe('present');
    expect(resolveCompetitionColumnsMode([...legacy, ...idv, ...comp, ...terms])).toBe('present');
  });
});

describe('award ceiling: summed per-action values replace the stale snapshot once loaded', () => {
  it('loaded: SUM of base_and_all_options_value, NULL (unknown) when any action did not report it, never COALESCE to 0', () => {
    const sql = awardCeilingSql('a', true);
    expect(sql).toBe('IF(COUNTIF(a.base_and_all_options_value IS NULL) = 0, SUM(a.base_and_all_options_value), NULL)');
    expect(sql).not.toMatch(/potential_award_value|COALESCE|IFNULL/);
  });
  it('not loaded yet: the existing snapshot expression, unchanged for today\'s readers', () => {
    expect(awardCeilingSql('', false)).toBe('ARRAY_AGG(potential_award_value IGNORE NULLS ORDER BY action_date DESC, mod_number DESC LIMIT 1)[SAFE_OFFSET(0)]');
  });
});

describe('live-schema gate: fail closed, check TYPES not just names', () => {
  const legacy = AWARDS_LEGACY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));
  const idv = IDV_IDENTITY_COLUMNS.map((c) => ({ name: c.target, dataType: c.type }));

  it('today (not required): 51 legacy → absent (legacy MERGE); 58 → present', () => {
    expect(resolveIdvIdentityColumnsMode(legacy)).toBe('absent');
    expect(resolveIdvIdentityColumnsMode([...legacy, ...idv])).toBe('present');
  });

  it('required + absent → THROWS (never silently falls back to 41 columns)', () => {
    expect(() => resolveIdvIdentityColumnsMode(legacy, { required: true })).toThrow(/REQUIRED .* but absent/);
    expect(resolveIdvIdentityColumnsMode([...legacy, ...idv], { required: true })).toBe('present');
  });

  it('partial → throws, required or not', () => {
    expect(() => resolveIdvIdentityColumnsMode([...legacy, ...idv.slice(0, 3)])).toThrow(/PARTIAL/);
    expect(() => resolveIdvIdentityColumnsMode([...legacy, ...idv.slice(0, 3)], { required: true })).toThrow(/PARTIAL/);
  });

  it('a STRING ordering_period_end_date is refused (type, not just name)', () => {
    const wrong = [...legacy, ...idv.map((c) => (c.name === 'ordering_period_end_date' ? { ...c, dataType: 'STRING' } : c))];
    expect(() => resolveIdvIdentityColumnsMode(wrong)).toThrow(/ordering_period_end_date: live STRING ≠ expected DATE/);
  });

  it('a legacy type drift or a missing legacy column is refused too', () => {
    const drift = legacy.map((c) => (c.name === 'action_date' ? { ...c, dataType: 'STRING' } : c));
    expect(() => resolveIdvIdentityColumnsMode(drift)).toThrow(/action_date: live STRING ≠ expected DATE/);
    expect(() => resolveIdvIdentityColumnsMode(legacy.filter((c) => c.name !== 'naics_code'))).toThrow(/missing legacy column\(s\): naics_code/);
  });

  it('an unknown live column is REPORTED (a rebuild would drop it) but does not block the MERGE', () => {
    const state = classifyAwardsSchema([...legacy, { name: 'surprise_col', dataType: 'STRING' }]);
    expect(state.unknownColumns).toEqual(['surprise_col']);
    expect(state.ok).toBe(true);
  });
});

describe('build-derived.sql (full rebuild) carries each transaction key once', () => {
  const sql = read(BUILD_DERIVED);
  const create = sql.indexOf('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`');
  const step1End = sql.indexOf(';', create);
  const step1 = sql.slice(create, step1End);

  it('step 1 keeps one row per non-blank contract_transaction_unique_key and never collapses blank keys', () => {
    expect(norm(step1)).toContain(norm(`QUALIFY NULLIF(contract_transaction_unique_key, '') IS NULL
      OR ROW_NUMBER() OVER ( PARTITION BY contract_transaction_unique_key`));
    expect(norm(step1)).toMatch(/\) = 1$/);
  });

  it('the keeper is the copy with the most exec fields filled (the 1c rule): exec_* exist only via this rebuild', () => {
    const order = step1.slice(step1.indexOf('ORDER BY', step1.indexOf('QUALIFY')));
    for (let i = 1; i <= 5; i++) {
      for (const f of ['name', 'amount']) expect(order).toContain(`IF(NULLIF(highly_compensated_officer_${i}_${f}, '') IS NULL, 0, 1)`);
    }
    // Most-filled first, then the old tie-breakers, then a content fingerprint so ties are deterministic.
    expect(order.indexOf(') DESC')).toBeGreaterThan(-1);
    expect(order.indexOf(') DESC')).toBeLessThan(order.indexOf('action_date, modification_number'));
    expect(order.indexOf('action_date, modification_number')).toBeLessThan(order.indexOf('FARM_FINGERPRINT('));
  });

  it('the conflicting-version guard runs on awards_raw BEFORE the CREATE and compares EVERY business column', () => {
    const marker = sql.indexOf('-- awards-txn-dedupe: v2');
    expect(marker).toBeGreaterThan(-1);
    expect(marker).toBeLessThan(create);
    const guard = sql.slice(marker, create);
    expect(guard).toMatch(/ASSERT NOT EXISTS \(/);
    expect(guard).toMatch(/FROM `market-assasin\.usaspending\.awards_raw`/);
    expect(guard).toMatch(/GROUP BY contract_transaction_unique_key/);
    // A full-row fingerprint, not a three-column comparison: copies that differ on recipient, NAICS, PSC, office,
    // description or amounts must refuse, not be collapsed (Reviewer B on #2817).
    expect(guard).toMatch(/FARM_FINGERPRINT\(TO_JSON_STRING\(t\)\)/);
    expect(guard).toMatch(/HAVING COUNT\(DISTINCT business_fp\) > 1/);
    expect(norm(guard)).toContain('SELECT * EXCEPT (');
    // Only the exec columns are excluded from the comparison.
    const except = guard.slice(guard.indexOf('EXCEPT ('), guard.indexOf(')', guard.indexOf('EXCEPT (')));
    const excluded = except.match(/[a-z_0-9]+/g)!.filter((w) => w !== 'EXCEPT');
    expect(excluded.sort()).toEqual([1, 2, 3, 4, 5].flatMap((i) => [`highly_compensated_officer_${i}_amount`, `highly_compensated_officer_${i}_name`]).sort());
    // Same population as step 1, so the guard and the QUALIFY judge the same rows.
    expect(norm(guard)).toContain('WHERE recipient_uei IS NOT NULL AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030');
  });

  it('an ASSERT right after step 1 proves the rebuilt table has no duplicated txn_id', () => {
    const after = sql.slice(step1End, sql.indexOf('CREATE OR REPLACE TABLE', step1End));
    expect(norm(after)).toContain(norm(`SELECT COUNTIF(txn_id IS NOT NULL AND txn_id != '') - COUNT(DISTINCT NULLIF(txn_id, ''))
      FROM \`market-assasin.usaspending.awards\``));
    expect(after).toMatch(/\) = 0 AS 'awards rebuild produced a duplicated txn_id'/);
  });
});

describe('the 0b duplicate report and the 0c EXCEPT list name real awards_raw columns (Release Bay JOB 51)', () => {
  const sql = read(BUILD_DERIVED);
  const create = sql.indexOf('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`');
  const exceptList = (from: number) => {
    const i = sql.indexOf('EXCEPT (', from);
    return sql.slice(i + 'EXCEPT ('.length, sql.indexOf(')', i)).match(/[a-z_0-9]+/g)!.sort();
  };
  // awards_raw's schema is the CSV header, sanitised by load-to-bq.sh (gsub("\\W"; "_")). awards-schema.ts records each
  // derived column's SOURCE header name, and step 1 of this same script reads those names from awards_raw on every
  // rebuild, so a wrong name would already have failed every past rebuild.
  const execSources = AWARDS_COLUMNS.filter((c) => /^exec_[1-5]_(name|amount)$/.test(c.target)).map((c) => c.source).sort();

  it('the excluded columns are exactly the exec SOURCE columns, and step 1 reads each of them from awards_raw', () => {
    expect(execSources).toHaveLength(10);
    const step1 = sql.slice(create, sql.indexOf(';', create));
    for (const c of execSources) expect(step1).toMatch(new RegExp(`\\b${c}\\b`));
    expect(exceptList(sql.indexOf('-- awards-txn-dedupe: v2'))).toEqual(execSources);
    expect(exceptList(sql.indexOf('-- awards-txn-dedupe-report: v1'))).toEqual(execSources);
  });

  it('load-to-bq.sh builds the awards_raw schema from the CSV header with \\W → _ (so header tokens are the column names)', () => {
    const loader = read('scripts/usaspending-ingest/load-to-bq.sh');
    expect(loader).toMatch(/HEADER=\$\(gcloud storage cat "\$SAMPLE_FILE"/);
    expect(loader).toContain(`gsub("\\\\W"; "_")`);
    expect(loader).toMatch(/--replace/);
  });

  it('the report runs BEFORE the 0c guard, persists to a table, uses the same population, and is printed', () => {
    const report = sql.indexOf('-- awards-txn-dedupe-report: v1');
    const guard = sql.indexOf('-- awards-txn-dedupe: v2');
    expect(report).toBeGreaterThan(-1);
    expect(report).toBeLessThan(guard);
    const body = sql.slice(report, guard);
    expect(body).toContain('CREATE OR REPLACE TABLE `market-assasin.usaspending.awards_raw_dup_report`');
    expect(norm(body)).toContain('WHERE recipient_uei IS NOT NULL AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030');
    for (const f of ['duplicate_keys', 'conflicted_keys', 'conflicted_rows', 'differing_columns']) expect(body).toContain(f);
    expect(body).toMatch(/LIMIT 5/);
    expect(body).toContain('SELECT * FROM `market-assasin.usaspending.awards_raw_dup_report`;');
  });
});

describe('award-terms DDL / backfill / rollback (tasks/award-terms-fields/) == AWARD_TERMS_COLUMNS', () => {
  const DIR = 'tasks/award-terms-fields';
  it('01-ddl ADD COLUMN names + types == AWARD_TERMS_COLUMNS, in order', () => {
    const adds = [...read(`${DIR}/01-ddl-add-columns.sql`).matchAll(/ADD COLUMN IF NOT EXISTS (\w+) (\w+)/g)].map((m) => ({ target: m[1], type: m[2] }));
    expect(adds).toEqual(AWARD_TERMS_COLUMNS.map((c) => ({ target: c.target, type: c.type })));
  });

  it('02-backfill projections are byte-equal to awardTermsSelectExpr(), and it only fills NULLs', () => {
    const sql = read(`${DIR}/02-backfill-from-raw.sql`);
    for (const col of AWARD_TERMS_COLUMNS) {
      expect(sql).toContain(awardTermsSelectExpr(col));
      expect(sql).toMatch(new RegExp(`${col.target}\\s+= IF\\(T\\.${col.target} IS NULL, S\\.${col.target}, T\\.${col.target}\\)`));
    }
  });

  it('99-rollback §A DROP list == AWARD_TERMS_COLUMNS, and EVERY line is commented out', () => {
    const sql = read(`${DIR}/99-rollback.sql`);
    const a = sql.slice(sql.indexOf('§A'), sql.indexOf('§B'));
    expect([...a.matchAll(/DROP COLUMN IF EXISTS (\w+)/g)].map((m) => m[1])).toEqual(TERMS);
    expect(sql.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--'))).toEqual([]);
  });
});
