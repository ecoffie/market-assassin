/**
 * Migration lint: a `-- migrate:no-transaction` file must hold exactly ONE statement (2026-11-29).
 *
 * scripts/migrate.ts sends a no-transaction file to Postgres as a single query. Postgres runs a multi-statement query as
 * one implicit transaction, so CREATE INDEX CONCURRENTLY inside it fails with 25001. 20261129_data_core_followup_indexes.sql
 * (two CONCURRENTLY statements) failed that way on its first apply (safely: nothing created) and was split.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(process.cwd(), 'supabase', 'migrations');
const NO_TX = /^--\s*migrate:no-transaction\s*$/im;

/** Statements left after removing comments, string literals and dollar-quoted bodies. */
export function statementCount(sql: string): number {
  const code = sql
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
  return code.split(';').filter((s) => s.trim()).length;
}

describe('statementCount', () => {
  it('ignores comments, strings and dollar-quoted bodies', () => {
    expect(statementCount("-- a; b;\nCREATE INDEX x ON t (c);")).toBe(1);
    expect(statementCount("COMMENT ON TABLE t IS 'a; b';")).toBe(1);
    expect(statementCount('DO $$ BEGIN PERFORM 1; END $$;')).toBe(1);
    expect(statementCount('CREATE INDEX a ON t (x);\nCREATE INDEX b ON t (y);')).toBe(2);
  });
});

describe('no-transaction migrations hold exactly one statement', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql') && NO_TX.test(readFileSync(join(DIR, f), 'utf8')));
  it('finds the no-transaction files', () => expect(files.length).toBeGreaterThan(0));
  it.each(files.map((f) => [f]))('%s', (f) => {
    expect(statementCount(readFileSync(join(DIR, f), 'utf8'))).toBe(1);
  });
});
