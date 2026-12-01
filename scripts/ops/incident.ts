/**
 * Ops incidents: list them, acknowledge one, or link the fix PR that closes the loop (src/lib/ops/alert-incidents.ts).
 *
 *   npx tsx scripts/ops/incident.ts list
 *   npx tsx scripts/ops/incident.ts ack ops:credential:sam                 # dry run: shows the row
 *   npx tsx scripts/ops/incident.ts ack ops:credential:sam --go            # writes
 *   npx tsx scripts/ops/incident.ts fix ops:credential:sam https://github.com/ecoffie/market-assassin/pull/1234 --go
 *
 * Dry run unless --go. Writes at most ONE row, by exact key (DATABASE_URL, same variable as scripts/migrate.ts). An incident is resolved
 * only by its check passing again; with a fix PR linked it closes as resolution 'fix_pr'.
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { Client } from 'pg';
import { LIST_SQL, PREVIEW_SQL, incidentUpdate, parseIncidentArgs } from '../../src/lib/ops/incident-cli';

async function main() {
  const c = parseIncidentArgs(process.argv.slice(2));
  const url = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!url) throw new Error('DATABASE_URL (or SUPABASE_DB_URL) is not set — same variable scripts/migrate.ts uses');
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false }, statement_timeout: 30_000 });
  await client.connect();
  try {
    if (c.cmd === 'list') {
      console.table((await client.query(LIST_SQL)).rows);
      return;
    }
    const preview = await client.query(PREVIEW_SQL, [c.key]);
    if (!preview.rowCount) throw new Error(`no incident ${c.key}`);
    console.table(preview.rows);
    if (!c.go) {
      console.log(`DRY RUN: would ${c.cmd === 'ack' ? 'acknowledge' : `link ${c.pr} to`} the row above. Re-run with --go to write.`);
      return;
    }
    const { sql, values } = incidentUpdate(c);
    const res = await client.query(sql, values);
    if (res.rowCount !== 1) throw new Error(`no row changed (${res.rowCount}): check the key${c.cmd === 'ack' ? ', that it is an open ops-alert incident' : ''}`);
    console.log(`✓ ${c.cmd} ${c.key}${c.cmd === 'fix' ? ` → ${c.pr}` : ''}`);
  } finally {
    await client.end();
  }
}

main().catch((e) => { console.error('incident FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
