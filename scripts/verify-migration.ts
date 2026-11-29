/**
 * Read-only post-apply check for one table. Logic: src/lib/db/verify-migration.ts.
 *
 *   npx tsx scripts/verify-migration.ts --table kb_rule_claims [--expect-rows 124] [--expect-columns claim_id,part,claim]
 *        [--expect-policies 0] [--public] [--schema public] [--migration 20261127_kb_rule_claims.sql]
 *
 * Apply runbook:  npm run migrate -- --go --only X.sql && npx tsx scripts/verify-migration.ts --table T --migration X.sql …
 * Exits 1 on any mismatch. Runs inside a READ ONLY transaction (DATABASE_URL, same as scripts/migrate.ts). Writes nothing.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { formatReport, migrationsTouching, verifyMigration, type QueryFn } from '../src/lib/db/verify-migration';

const argv = process.argv.slice(2);
const val = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const num = (name: string) => { const v = val(name); if (v == null) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a non-negative integer`); return n; };

async function main() {
  const table = val('table');
  if (!table) throw new Error('usage: --table <name> [--expect-rows N] [--expect-columns a,b,c] [--expect-policies N] [--public] [--migration file.sql]');
  const url = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!url) throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is not set — same variable scripts/migrate.ts uses');

  const dir = join(process.cwd(), 'supabase', 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((version) => ({ version, sql: readFileSync(join(dir, version), 'utf8') }));
  const named = val('migration');
  const versions = named ? named.split(',') : migrationsTouching(table, files);
  const migrations = versions.map((v) => {
    const f = files.find((x) => x.version === v);
    if (!f) throw new Error(`migration file ${v} not found in supabase/migrations`);
    return { version: v, checksum: createHash('sha256').update(f.sql).digest('hex').slice(0, 16) };
  });

  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false }, statement_timeout: 60_000 });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    const q: QueryFn = async (sql, params) => (await client.query(sql, params as unknown[])).rows;
    const report = await verifyMigration(q, {
      table,
      schema: val('schema'),
      expectColumns: val('expect-columns')?.split(',').map((s) => s.trim()).filter(Boolean),
      expectRows: num('expect-rows'),
      expectPolicies: num('expect-policies'),
      public: argv.includes('--public'),
      migrations,
    });
    console.log(formatReport(report));
    await client.query('ROLLBACK');
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error('verify-migration FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
