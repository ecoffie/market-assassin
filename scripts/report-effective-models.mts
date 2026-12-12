/**
 * READ-ONLY: per job, which provider/model production actually served (llm_usage_log), against the model-table
 * default, with call share, cost, failure share and fallback share. Jobs whose most-called model is not the default
 * are flagged DIFFERS. Logic + tests: src/lib/llm/effective-model-report.ts.
 *
 * Runs inside a READ ONLY transaction. Aggregates in SQL (no row cap). Never selects user_email.
 *
 * Usage (needs DATABASE_URL or SUPABASE_DB_URL in .env.local; run on a machine with production read access):
 *   npx tsx scripts/report-effective-models.mts             # last 7 days
 *   npx tsx scripts/report-effective-models.mts --days 30
 *   npx tsx scripts/report-effective-models.mts --json      # machine-readable
 */
import { config } from 'dotenv';
import pg from 'pg';
import { effectiveModelQuery, effectiveModelReport, formatEffectiveModelReport, type UsageAggRow } from '../src/lib/llm/effective-model-report';

config({ path: '.env.local' });

const argv = process.argv.slice(2);
const daysArg = argv.indexOf('--days');
const days = daysArg >= 0 ? Number(argv[daysArg + 1]) : 7;
if (!Number.isFinite(days) || days <= 0 || days > 365) {
  console.error('--days must be a number from 1 to 365');
  process.exit(2);
}

async function main() {
  const conn = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!conn) {
    console.error('DATABASE_URL (or SUPABASE_DB_URL) is not set in .env.local');
    process.exit(2);
  }
  const client = new pg.Client({ connectionString: conn, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const q = effectiveModelQuery(days);
    const { rows } = await client.query<UsageAggRow>(q.text, q.params);
    await client.query('ROLLBACK');
    const report = effectiveModelReport(rows);
    console.log(argv.includes('--json') ? JSON.stringify({ days, ...report }, null, 2) : formatEffectiveModelReport(report, days));
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error('failed:', (e as Error).message);
  process.exit(1);
});
