/**
 * READ-ONLY: which jobs still call gpt-4o / gpt-4o-mini in production, and how much, from llm_usage_log.
 *
 * gpt-4o and gpt-4o-mini shut down on 2027-01-14 (OpenAI deprecations page). The retiring-model report
 * (retiringModelReport in src/lib/llm/model-table.ts) lists the CODE defaults on those models; this script shows what
 * production actually ran over the last N days, so the inventory is not built on code defaults alone (production env
 * can override any of them).
 *
 * Runs inside a READ ONLY transaction, so it cannot write even by mistake. Aggregates in SQL (no row cap).
 * Output: per (tool, job, provider, model): calls, prompt + completion tokens, logged cost, first and last seen.
 * No user emails are printed; distinct users is a count only.
 *
 * Usage (needs DATABASE_URL or SUPABASE_DB_URL in .env.local; run on a machine with production read access):
 *   npx tsx scripts/report-retiring-model-usage.mts            # last 30 days, retiring models only
 *   npx tsx scripts/report-retiring-model-usage.mts --days 7
 *   npx tsx scripts/report-retiring-model-usage.mts --all      # every model, to see what each job runs on now
 */
import { config } from 'dotenv';
import pg from 'pg';
import { RETIRING_MODELS } from '../src/lib/llm/model-table';
import { retiringUsageQuery } from '../src/lib/llm/retiring-usage-query';

config({ path: '.env.local' });

const argv = process.argv.slice(2);
const daysArg = argv.indexOf('--days');
const days = daysArg >= 0 ? Number(argv[daysArg + 1]) : 30;
const all = argv.includes('--all');
if (!Number.isFinite(days) || days <= 0 || days > 365) {
  console.error('--days must be a number from 1 to 365');
  process.exit(2);
}

const retiring = Object.keys(RETIRING_MODELS); // ['gpt-4o', 'gpt-4o-mini']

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
    // A model matches a retiring entry when it is that alias or one of its dated snapshots (gpt-4o-2024-11-20).
    // The SQL lives in src/lib/llm/retiring-usage-query.ts, tested on PGlite with synthetic rows.
    const q = retiringUsageQuery({ days, models: all ? null : retiring });
    const { rows } = await client.query(q.grouped, q.params);
    const { rows: [tot] } = await client.query(q.total, q.params);
    await client.query('ROLLBACK');

    console.log(`llm_usage_log, last ${days} days, ${all ? 'all models' : `models: ${retiring.join(', ')} (+ dated snapshots)`}`);
    console.log(`total: ${tot.calls} calls, $${tot.cost_usd ?? 0} logged cost`);
    console.log('');
    console.log(['tool', 'job', 'provider', 'model', 'calls', 'users', 'prompt_tok', 'completion_tok', 'cost_usd', 'first_seen', 'last_seen'].join('\t'));
    for (const r of rows) {
      console.log([r.tool, r.job || '-', r.provider || '-', r.model || '-', r.calls, r.users, r.prompt_tokens, r.completion_tokens, r.cost_usd ?? '', new Date(r.first_seen).toISOString().slice(0, 16), new Date(r.last_seen).toISOString().slice(0, 16)].join('\t'));
    }
    if (!rows.length) console.log('(no rows)');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error('failed:', (e as Error).message);
  process.exit(1);
});
