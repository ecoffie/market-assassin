/**
 * Load the KMisener90 GAO Bid Protest Dataset (CC BY 4.0) into public.gao_protest_decisions.
 *
 * Dry run (default — reads the file, prints stats and samples, writes nothing):
 *   npx tsx scripts/load-gao-protest-dataset.mts --file ~/Downloads/GAO5kSplit_0.5Beta_CSV.csv \
 *     --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
 *
 * Write (only after migration 20261204_gao_protest_decisions.sql is applied with Eric's approval):
 *   npx tsx --env-file=.env.local scripts/load-gao-protest-dataset.mts --file <csv> --commit <hash> --go
 *
 * --commit is the dataset repository commit the file came from; it is stored on every row (attribution).
 * Upserts on the deterministic id, so a re-run updates rows rather than duplicating them. A write refuses
 * to start if the file's decision count differs from --expect-decisions (default 5659, measured 2026-12-04).
 */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { buildDecisionRecords, parseDatasetCsv } from '../src/lib/gao-protests/dataset';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const file = arg('file');
const commit = arg('commit');
const go = process.argv.includes('--go');
const expectDecisions = Number(arg('expect-decisions') ?? 5659);
const batchSize = Number(arg('batch') ?? 100);

if (!file || !commit || !/^[0-9a-f]{7,40}$/.test(commit)) {
  console.error('usage: --file <csv> --commit <dataset git commit hash> [--go] [--expect-decisions N] [--batch N]');
  process.exit(2);
}

const rows = parseDatasetCsv(readFileSync(file, 'utf8'));
const { records, invalidDates, stats } = buildDecisionRecords(rows, commit);

console.log(JSON.stringify({ mode: go ? 'WRITE' : 'DRY RUN', file, commit, stats, invalidDates: invalidDates.length }, null, 2));
if (invalidDates.length) console.log('invalid dates (first 10):', invalidDates.slice(0, 10));
const noMarker = records.filter((r) => r.text_status === 'present' && r.decision_text === null);
console.log(`text present but no "Matter of:" marker: ${noMarker.length}`);
for (const r of noMarker.slice(0, 5)) console.log(`  - ${r.published_date} ${r.case_name} ${r.b_number_field}`);
const sample = records.find((r) => r.raw_fragment_count > 1 && r.decision_text);
if (sample) {
  console.log('sample multi-fragment decision:', {
    case_name: sample.case_name,
    b_numbers: sample.b_numbers,
    published_date: sample.published_date,
    source_url: sample.source_url,
    fragments: sample.raw_fragment_count,
    decision_text_head: sample.decision_text?.slice(0, 300),
  });
}

if (!go) {
  console.log('Dry run only. Nothing written.');
  process.exit(0);
}

if (stats.decisions !== expectDecisions) {
  console.error(`Refusing to write: ${stats.decisions} decisions, expected ${expectDecisions}. Check the file or pass --expect-decisions.`);
  process.exit(1);
}
if (invalidDates.length) {
  console.error(`Refusing to write: ${invalidDates.length} decisions have an unparseable date.`);
  process.exit(1);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --go.');
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });

let written = 0;
for (let i = 0; i < records.length; i += batchSize) {
  const batch = records.slice(i, i + batchSize).map((r) => ({ ...r, loaded_at: new Date().toISOString() }));
  const { error } = await supabase.from('gao_protest_decisions').upsert(batch, { onConflict: 'id' });
  if (error) {
    console.error(`batch at ${i} failed after ${written} rows written:`, error.message);
    process.exit(1);
  }
  written += batch.length;
  if (written % 1000 < batchSize) console.log(`written ${written}/${records.length}`);
}

const { count, error: countError } = await supabase
  .from('gao_protest_decisions')
  .select('id', { count: 'exact', head: true })
  .eq('source_version', commit);
if (countError || count === null) {
  console.error('wrote rows but could not verify the count:', countError?.message ?? 'count unavailable');
  process.exit(1);
}
console.log(`done: wrote ${written}; table holds ${count} rows for commit ${commit}`);
if (count !== records.length) process.exit(1);
