import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReadOnly, bindBigQuery, bindPostgres, coerceParam, parsePack, parseParamArgs } from './query-pack';

const DIR = join(process.cwd(), 'scripts', 'queries');
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql'));

describe('every shipped pack', () => {
  it('the five seed packs exist', () => {
    expect(FILES.sort()).toEqual(['buyers-by-state.sql', 'dup-txn-ids.bq.sql', 'outcome-loop-coverage.sql', 'paywall-drift.sql', 'sol-id-fill-by-month.bq.sql']);
  });
  for (const f of FILES) {
    it(`${f}: parses, is a single read statement, declares a title and an about line, and binds with defaults`, () => {
      const p = parsePack(f, readFileSync(join(DIR, f), 'utf8'));
      expect(p.title.length).toBeGreaterThan(5);
      expect(p.about.length).toBeGreaterThan(20);
      if (p.engine === 'postgres') {
        const b = bindPostgres(p, {});
        expect(b.sql).not.toMatch(/(?<!:):[a-z_]/i);
      } else {
        expect(bindBigQuery(p, {}).sql).not.toMatch(/(?<!:):[a-z_]/i);
      }
    });
  }
  it('engine follows the extension', () => {
    expect(parsePack('dup-txn-ids.bq.sql', readFileSync(join(DIR, 'dup-txn-ids.bq.sql'), 'utf8')).engine).toBe('bigquery');
    expect(parsePack('paywall-drift.sql', readFileSync(join(DIR, 'paywall-drift.sql'), 'utf8')).engine).toBe('postgres');
  });
});

describe('read-only enforcement', () => {
  it.each([
    ['DELETE FROM awards', /must start with SELECT or WITH/],
    ['SELECT 1; DROP TABLE x', /exactly one statement/],
    ['WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d', /contains DELETE/],
    ['SELECT * FROM t FOR UPDATE', /contains UPDATE/],
    ['SELECT set_config(1); COMMIT', /exactly one statement/],
  ])('refuses %s', (sql, re) => {
    expect(() => assertReadOnly(sql)).toThrow(re);
  });
  it('allows reads whose strings, identifiers and casts merely mention write words', () => {
    expect(() => assertReadOnly("SELECT created_at, 'DELETE me' AS note, count(*)::int FROM updates_log")).not.toThrow();
    expect(() => assertReadOnly('WITH x AS (SELECT 1) SELECT * FROM x;')).not.toThrow();
  });
});

describe('side-effect functions (Reviewer A, 2026-12-04)', () => {
  it.each([
    'SELECT pg_terminate_backend(123)',
    'SELECT pg_cancel_backend(pid) FROM pg_stat_activity',
    "SELECT set_config('statement_timeout', '0', false)",
    'SELECT pg_reload_conf()',
    'SELECT pg_rotate_logfile()',
    'SELECT pg_sleep(600)',
    "SELECT pg_sleep_for('5 minutes')",
    'SELECT pg_advisory_lock(1)',
    'SELECT pg_advisory_xact_lock(1)',
    'SELECT pg_try_advisory_lock(1)',
    'SELECT pg_advisory_lock_shared(1)',
    'SELECT pg_try_advisory_xact_lock_shared(1)',
    "SELECT lo_import('/etc/passwd')",
    "SELECT lo_export(1, '/tmp/x')",
    'SELECT lo_unlink(1)',
    "SELECT pg_read_file('postgresql.conf')",
    "SELECT pg_read_binary_file('x')",
    "SELECT pg_ls_dir('.')",
    "SELECT pg_stat_file('x')",
    "SELECT nextval('seq')",
    "SELECT setval('seq', 1)",
    "SELECT pg_notify('ch', 'x')",
    'SELECT txid_current()',
    "SELECT pg_create_restore_point('x')",
    'SELECT pg_switch_wal()',
    'SELECT pg_promote()',
    "SELECT pg_logical_emit_message(true, 'p', 'x')",
    "SELECT pg_create_logical_replication_slot('s', 'pgoutput')",
    "SELECT pg_drop_replication_slot('s')",
    // spelling variants
    'SELECT PG_SLEEP (1)',
    'SELECT pg_catalog.pg_sleep(1)',
    'SELECT "pg_sleep"(1)',
    'SELECT pg_catalog."pg_terminate_backend"(1)',
    'SELECT pg_sleep/* gap */(1)',
    'WITH x AS (SELECT pg_advisory_lock(42)) SELECT * FROM x',
  ])('refuses %s', (sql) => {
    expect(() => assertReadOnly(sql)).toThrow(/side-effect function/);
  });
  it.each([
    "SELECT pg_stat_reset()",
    "SELECT pg_stat_reset_shared('bgwriter')",
    "SELECT pg_stat_reset_single_table_counters('t'::regclass)",
    "SELECT pg_stat_statements_reset()",
  ])('refuses statistics reset %s (Reviewer B, #2958)', (sql) => {
    expect(() => assertReadOnly(sql)).toThrow(/side-effect function/);
  });
});

describe('functions that execute SQL text (Reviewer B, #2958)', () => {
  it.each([
    // the denied call hidden inside the string argument
    "SELECT query_to_xml('SELECT pg_terminate_backend(1)', true, true, '')",
    "SELECT * FROM ts_stat('SELECT pg_sleep(600)::text::tsvector')",
    "SELECT query_to_xml_and_xmlschema('SELECT pg_sleep(600)', true, true, '')",
    "SELECT query_to_xmlschema('SELECT set_config(''statement_timeout'', ''0'', false)', true, true, '')",
    "SELECT cursor_to_xml('c', 1, true, true, '')",
    "SELECT cursor_to_xmlschema('c', true, true, '')",
    "SELECT ts_rewrite('a & b'::tsquery, 'SELECT pg_advisory_lock(1)::text::tsquery, ''x''::tsquery')",
    "SELECT * FROM dblink('host=x', 'SELECT pg_terminate_backend(1)') AS t(a int)",
    "SELECT dblink_exec('host=x', 'DROP TABLE t')",
    // spelling variants
    "SELECT pg_catalog.query_to_xml('SELECT 1', true, true, '')",
    "SELECT \"ts_stat\"('SELECT 1')",
    "SELECT QUERY_TO_XML /* gap */ ('SELECT 1', true, true, '')",
  ])('refuses %s', (sql) => {
    expect(() => assertReadOnly(sql)).toThrow(/executes SQL text/);
  });
  it('does not refuse a column or string that merely names one', () => {
    expect(() => assertReadOnly("SELECT ts_stat_total, 'see query_to_xml(...)' AS note FROM t")).not.toThrow();
  });
});

describe('side-effect functions, continued', () => {
  it('COPY ... PROGRAM stays refused', () => {
    expect(() => assertReadOnly("SELECT 1 FROM (COPY t TO PROGRAM 'x') s")).toThrow(/contains COPY/);
  });
  it('does not refuse columns, aliases or strings that merely contain a denied name', () => {
    expect(() => assertReadOnly('SELECT set_config_note, nextval_cache, pg_sleep_total FROM ops_log')).not.toThrow();
    expect(() => assertReadOnly("SELECT 'call pg_sleep(1) later' AS note, my_set_config(1) FROM t")).not.toThrow();
    expect(() => assertReadOnly('SELECT current_setting(\'timezone\'), count(*)::int FROM t -- pg_sleep(1)')).not.toThrow();
  });
});

describe('parameters', () => {
  const pack = parsePack('t.sql', "-- @title T test pack\n-- @about about text for the test pack\n-- @param state text = FL\n-- @param since date\n-- @param n int = 5\nSELECT :state, :since, :state, count(*)::int FROM x LIMIT :n");
  it('Postgres binds :name → $n (never interpolated), reusing an index for a repeated name; casts untouched', () => {
    const b = bindPostgres(pack, { since: '2026-01-01' });
    expect(b.sql).toBe('SELECT $1, $2, $1, count(*)::int FROM x LIMIT $3');
    expect(b.values).toEqual(['FL', '2026-01-01', 5]);
  });
  it('BigQuery binds :name → @name with typed --parameter flags', () => {
    const b = bindBigQuery(pack, { since: '2026-01-01', n: '9' });
    expect(b.sql).toContain('SELECT @state, @since, @state');
    expect(b.flags).toEqual(['--parameter=state:STRING:FL', '--parameter=since:DATE:2026-01-01', '--parameter=n:INT64:9']);
  });
  it('validates types, requires a value, and refuses undeclared parameters', () => {
    expect(() => bindPostgres(pack, {})).toThrow(/missing --param since/);
    expect(() => coerceParam({ name: 'n', type: 'int' }, 'x')).toThrow(/integer/);
    expect(() => coerceParam({ name: 'd', type: 'date' }, '2026/01/01')).toThrow(/YYYY-MM-DD/);
    expect(() => parsePack('u.sql', '-- @title U\nSELECT :ghost')).toThrow(/not declared/);
    expect(() => parsePack('Bad Name.sql', 'SELECT 1')).toThrow(/lower-case/);
  });
  it('--param k=v parsing (values may contain =)', () => {
    expect(parseParamArgs(['x', '--param', 'state=VA', '--param', 'q=a=b'])).toEqual({ state: 'VA', q: 'a=b' });
    expect(() => parseParamArgs(['--param', 'novalue'])).toThrow(/k=v/);
  });
});
