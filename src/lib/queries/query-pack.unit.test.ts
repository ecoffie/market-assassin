import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertReadOnly, bindBigQuery, bindPostgres, coerceParam, parsePack, parseParamArgs } from './query-pack';

const DIR = join(process.cwd(), 'scripts', 'queries');
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql'));

describe('every shipped pack', () => {
  it('the five seed packs exist', () => {
    expect(FILES.sort()).toEqual(['customers-by-state.sql', 'dup-txn-ids.bq.sql', 'outcome-loop-coverage.sql', 'paywall-drift.sql', 'sol-id-fill-by-month.bq.sql']);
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
