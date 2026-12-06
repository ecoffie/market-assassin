/**
 * Run a named read-only query pack. Logic: src/lib/queries/query-pack.ts. Packs: scripts/queries/.
 *
 *   npm run q -- --list
 *   npm run q -- <name> [--param k=v ...] [--json]
 *
 * Postgres packs: DATABASE_URL (same as scripts/migrate.ts), BEGIN TRANSACTION READ ONLY, statement_timeout 60s,
 * always rolled back. BigQuery packs: the `bq` CLI with the caller's gcloud login, --maximum_bytes_billed 20 GB.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { bindBigQuery, bindPostgres, parsePack, parseParamArgs, type QueryPack } from '../src/lib/queries/query-pack';

const DIR = join(process.cwd(), 'scripts', 'queries');
const argv = process.argv.slice(2);

function loadPacks(): QueryPack[] {
  return readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => parsePack(f, readFileSync(join(DIR, f), 'utf8')));
}

async function main() {
  const packs = loadPacks();
  if (!argv.length || argv[0] === '--list') {
    for (const p of packs) {
      console.log(`${p.name.padEnd(28)} ${p.engine.padEnd(9)} ${p.title}`);
      if (p.about) console.log(`${' '.repeat(39)}${p.about}`);
      for (const pa of p.params) console.log(`${' '.repeat(39)}--param ${pa.name}=<${pa.type}>${pa.default != null ? ` (default ${pa.default})` : ''}`);
    }
    return;
  }
  const pack = packs.find((p) => p.name === argv[0]);
  if (!pack) throw new Error(`unknown pack ${JSON.stringify(argv[0])} — npm run q -- --list`);
  const given = parseParamArgs(argv);
  const json = argv.includes('--json');

  if (pack.engine === 'bigquery') {
    const { sql, flags } = bindBigQuery(pack, given);
    const out = execFileSync('bq', ['--location=US', 'query', '--nouse_legacy_sql', `--format=${json ? 'json' : 'pretty'}`,
      '--maximum_bytes_billed=21474836480', '--max_rows=1000', ...flags], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
    process.stdout.write(out);
    return;
  }

  const url = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!url) throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is not set — same variable scripts/migrate.ts uses');
  const { sql, values } = bindPostgres(pack, given);
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false }, statement_timeout: 60_000 });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    const res = await client.query(sql, values);
    if (json) console.log(JSON.stringify(res.rows, null, 2));
    else console.table(res.rows);
    console.error(`(${res.rowCount} row(s) · ${pack.name} · read-only)`);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}

main().catch((e) => { console.error('q FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
