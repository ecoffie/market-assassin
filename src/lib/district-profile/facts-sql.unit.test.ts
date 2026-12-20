import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildFactsDdl, buildFactsMergeSql, factsSelectExpr, factsSourceSelect, FACTS_COLUMNS, FACTS_SOURCE_COLUMNS,
} from './facts-schema';
import { buildDistrictAnnualSql, buildDistrictTopSql, FLAG_MEASURES, NOT_LOADED, NOT_REPORTED } from './rollup-sql';

const dir = join(__dirname, '../../../tasks/district-profile');
const file = (name: string) => readFileSync(join(dir, name), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('award_district_facts schema', () => {
  it('has 18 columns, 16 read from the CSV, txn_id first', () => {
    expect(FACTS_COLUMNS).toHaveLength(18);
    expect(FACTS_SOURCE_COLUMNS).toHaveLength(16);
    expect(FACTS_COLUMNS[0].target).toBe('txn_id');
    expect(new Set(FACTS_COLUMNS.map((c) => c.target)).size).toBe(18);
  });

  it('reads the dictionary-checked CSV names', () => {
    for (const name of ['c8a_program_participant', 'black_american_owned_business', 'contracting_officers_determination_of_business_size_code', 'contract_transaction_unique_key']) {
      expect(FACTS_SOURCE_COLUMNS).toContain(name);
    }
  });

  it('normalizes districts to two digits and never guesses', () => {
    const d = FACTS_COLUMNS.find((c) => c.target === 'pop_cd_current')!;
    const sql = factsSelectExpr(d, 'weekly_staging');
    expect(sql).toMatch(/LPAD\(REGEXP_EXTRACT/);
    expect(sql).toMatch(/ELSE NULL END AS pop_cd_current$/);
  });

  it('keeps an unclear flag NULL (unknown), never FALSE', () => {
    const f = FACTS_COLUMNS.find((c) => c.target === 'black_american_owned')!;
    const sql = factsSelectExpr(f, 'weekly_staging');
    expect(sql).toMatch(/THEN TRUE/);
    expect(sql).toMatch(/THEN FALSE/);
    expect(sql).toMatch(/ELSE NULL END AS black_american_owned$/);
  });

  it('dedupes the source to one row per transaction', () => {
    expect(factsSourceSelect({ sourceFq: 's', loadSource: 'weekly_staging' })).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(\s*PARTITION BY contract_transaction_unique_key/);
  });

  it('the weekly MERGE matches on txn_id and writes every column', () => {
    const sql = buildFactsMergeSql({ factsFq: 'p.d.f', stagingFq: 'p.d.s' });
    expect(sql).toMatch(/ON T\.txn_id = S\.txn_id/);
    for (const c of FACTS_COLUMNS) expect(sql).toContain(`S.${c.target}`);
    expect(sql).not.toMatch(/\bawards\b/);
  });
});

describe('tasks/district-profile SQL files match the code', () => {
  it('01 creates exactly buildFactsDdl() and lists all 16 source columns in its preflight', () => {
    const sql = file('01-ddl-create-facts-table.sql');
    expect(flat(sql)).toContain(flat(buildFactsDdl('award_district_facts')));
    for (const c of FACTS_SOURCE_COLUMNS) expect(sql).toContain(`'${c}'`);
  });

  it('02 uses the shared source SELECT and only inserts, never updates or deletes', () => {
    const sql = file('02-backfill-facts-from-raw.sql');
    expect(flat(sql)).toContain(flat(factsSourceSelect({ sourceFq: 'awards_raw', loadSource: 'awards_raw', fiscalYearParam: '@fiscal_year' })));
    const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\b(UPDATE|DELETE|MERGE|DROP|TRUNCATE)\b/i);
    expect(code).toMatch(/IF @apply THEN/);
    expect(code).not.toMatch(/INSERT INTO awards\b/);
  });

  it('03 is exactly the two rollup builders', () => {
    const sql = file('03-build-rollups.sql');
    expect(flat(sql)).toContain(flat(buildDistrictAnnualSql({ awardsFq: 'awards', factsFq: 'award_district_facts', annualFq: 'district_annual', fromFy: 2015 })));
    expect(flat(sql)).toContain(flat(buildDistrictTopSql({ awardsFq: 'awards', factsFq: 'award_district_facts', topFq: 'district_top', fromFy: 2015 })));
  });

  it('05 is read-only and 99 ships fully commented', () => {
    const verify = file('05-verify-after-execution.sql').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(verify).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|DROP|CREATE|TRUNCATE)\b/i);
    const rollback = file('99-rollback.sql').split('\n').filter((l) => l.trim() && !l.trim().startsWith('--'));
    expect(rollback).toEqual([]);
  });
});

describe('rollups', () => {
  const annual = buildDistrictAnnualSql({ awardsFq: 'a', factsFq: 'f', annualFq: 'x', fromFy: 2015 });
  it('keeps unassigned money under sentinels, never in a district', () => {
    expect(annual).toContain(`'${NOT_LOADED}'`);
    expect(annual).toContain(`'${NOT_REPORTED}'`);
  });
  it('builds a TRUE and a KNOWN measure for every fact', () => {
    for (const m of FLAG_MEASURES) {
      expect(annual).toContain(`AS ${m.key}_obl`);
      expect(annual).toContain(`AS ${m.key}_known_obl`);
    }
  });
  it('the top table excludes sentinel districts', () => {
    const top = buildDistrictTopSql({ awardsFq: 'a', factsFq: 'f', topFq: 'y', fromFy: 2015 });
    expect(top).toMatch(new RegExp(`district NOT IN \\('${NOT_LOADED}', '${NOT_REPORTED}'\\)`));
  });
});
