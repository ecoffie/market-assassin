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
 * Check the target database only (no file needed; reads one count, writes nothing):
 *   npx tsx --env-file=.env.local scripts/load-gao-protest-dataset.mts --check-db
 *
 * --go and --check-db run a pre-flight BEFORE reading the file: they print the target database host and stop
 * unless public.gao_protest_decisions exists and the service role can read it.
 *
 * --commit is the dataset repository commit the file came from; it is stored on every row (attribution).
 * Upserts on the deterministic id, so a re-run updates rows rather than duplicating them. A write refuses
 * to start if the file's decision count differs from --expect-decisions (default 5659, measured 2026-12-04).
 */
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { buildDecisionRecords, decisionId, parseDatasetCsv } from '../src/lib/gao-protests/dataset';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const file = arg('file');
const commit = arg('commit');
const go = process.argv.includes('--go');
const checkDb = process.argv.includes('--check-db');
const expectDecisions = Number(arg('expect-decisions') ?? 5659);
const batchSize = Number(arg('batch') ?? 100);

const TABLE = 'gao_protest_decisions';
const MIGRATION = '20261204_gao_protest_decisions.sql';

/** Pre-flight: name the target database, then require the table to exist and be readable. Writes nothing. */
async function preflight(): Promise<SupabaseClient> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Pre-flight failed: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set.');
    console.error('Run with --env-file=.env.local from a checkout whose .env.local points at the intended database.');
    process.exit(1);
  }
  let host: string;
  try { host = new URL(url).host; } catch {
    console.error('Pre-flight failed: NEXT_PUBLIC_SUPABASE_URL is not a valid URL.');
    process.exit(1);
  }
  console.log(`target database: ${host}`);
  const client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  // A GET (not HEAD) so a missing-table error arrives with its code and message.
  const { count, error } = await client.from(TABLE).select('id', { count: 'exact' }).range(0, 0);
  if (error) {
    const missing = error.code === '42P01' || error.code === 'PGRST205' || /does not exist|could not find the table/i.test(error.message);
    if (missing) {
      console.error(`Pre-flight failed: table public.${TABLE} does not exist on ${host}.`);
      console.error(`Apply it first, only after review and Eric's approval: npm run migrate -- --go --only ${MIGRATION}`);
    } else {
      console.error(`Pre-flight failed: could not read public.${TABLE} on ${host}: ${error.code ?? ''} ${error.message}`);
    }
    process.exit(1);
  }
  if (count === null) {
    console.error(`Pre-flight failed: public.${TABLE} on ${host} returned no row count.`);
    process.exit(1);
  }
  console.log(`pre-flight ok: public.${TABLE} exists on ${host} with ${count} rows`);
  return client;
}

if (checkDb) {
  await preflight();
  process.exit(0);
}

if (!file || !commit || !/^[0-9a-f]{7,40}$/.test(commit)) {
  console.error('usage: --file <csv> --commit <dataset git commit hash> [--go] [--expect-decisions N] [--batch N] | --check-db');
  process.exit(2);
}

const supabaseForWrite = go ? await preflight() : null;

const rows = parseDatasetCsv(readFileSync(file, 'utf8'));
const { records, invalidDates, stats } = buildDecisionRecords(rows, commit);

console.log(JSON.stringify({ mode: go ? 'WRITE' : 'DRY RUN', file, commit, stats, invalidDates: invalidDates.length }, null, 2));
if (invalidDates.length) console.log('invalid dates (first 10):', invalidDates.slice(0, 10));
const noMarker = records.filter((r) => r.text_status === 'opening_missing' || r.text_status === 'unrecognized_page');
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

if (process.argv.includes('--inspect-unmarked')) {
  // Diagnostic only: what do decisions with text but no "Matter of:" marker look like? Counts candidate
  // markers and the year spread, then prints the opening of a few samples. Writes nothing.
  const candidates: Record<string, RegExp> = {
    'matter of (any case/space, no colon needed)': /matter[\s ]+of\b/i,
    'File: B-': /File:[\s ]*B-\d/,
    'DECISION heading': /\bDECISION\b/,
    'Comptroller General': /Comptroller General/i,
    'DIGEST': /\bDIGEST\b/,
    'protest is denied|sustained|dismissed': /protest is (?:denied|sustained|dismissed)/i,
    'pdf/attachment wording': /\.pdf\b|download/i,
  };
  const counts: Record<string, number> = Object.fromEntries(Object.keys(candidates).map((k) => [k, 0]));
  const byYear: Record<string, number> = {};
  const lengths: number[] = [];
  for (const r of noMarker) {
    const t = r.raw_text ?? '';
    lengths.push(t.length);
    byYear[r.published_date.slice(0, 4)] = (byYear[r.published_date.slice(0, 4)] ?? 0) + 1;
    for (const [k, re] of Object.entries(candidates)) if (re.test(t)) counts[k]++;
  }
  lengths.sort((a, b) => a - b);
  const pct = (p: number) => lengths[Math.min(lengths.length - 1, Math.floor(p * lengths.length))] ?? 0;
  const withMarkerByYear: Record<string, number> = {};
  for (const r of records) {
    if (r.decision_text) withMarkerByYear[r.published_date.slice(0, 4)] = (withMarkerByYear[r.published_date.slice(0, 4)] ?? 0) + 1;
  }
  console.log('\n--- unmarked decisions:', noMarker.length);
  console.log('candidate markers (decisions containing each):', counts);
  console.log('by year (unmarked / with marker):', Object.keys({ ...byYear, ...withMarkerByYear }).sort()
    .map((y) => `${y}: ${byYear[y] ?? 0} / ${withMarkerByYear[y] ?? 0}`));
  console.log('raw_text length p10/p50/p90:', pct(0.1), pct(0.5), pct(0.9));
  const step = Math.max(1, Math.floor(noMarker.length / 4));
  for (const r of [0, step, 2 * step, 3 * step].map((i) => noMarker[i]).filter(Boolean)) {
    const t = (r.raw_text ?? '').replace(/\s+/g, ' ');
    const b = r.b_numbers[0] ? t.indexOf(r.b_numbers[0], 200) : -1;
    console.log(`\n# ${r.published_date} | ${r.case_name} | ${r.b_number_field} | ${t.length} chars`);
    console.log('  opening:', t.slice(0, 400));
    console.log('  last 300:', t.slice(-300));
    if (b >= 0) console.log('  around B-number:', t.slice(Math.max(0, b - 200), b + 300));
  }
}

if (process.argv.includes('--inspect-orphans')) {
  // Diagnostic only: decisions without "Matter of:" start mid-prose. Is their opening attached to a
  // DIFFERENT key (head and tail split across groups), or absent from the file? Writes nothing.
  const FOOTER = /Privacy Policy/;
  const hasFooter = (t: string | null) => !!t && FOOTER.test(t.slice(-3000));
  const startsWithUrl = (t: string | null) => !!t && t.trimStart().startsWith('https://www.gao.gov/');
  const recById = new Map(records.map((r) => [r.id, r]));
  const recordFor = (r: { caseName: string; bNumberField: string; publishedDate: string }) =>
    recById.get(decisionId(r.caseName, r.bNumberField, r.publishedDate));
  const unmarkedIds = new Set(noMarker.map((r) => r.id));
  const marked = records.filter((r) => r.decision_text);
  const headOnly = marked.filter((r) => !hasFooter(r.raw_text));
  const byB = new Map<string, typeof records>();
  for (const r of records) for (const b of r.b_numbers) byB.set(b, [...(byB.get(b) ?? []), r]);

  let partner = 0, partnerHeadOnly = 0, partnerSameDate = 0, partnerSameCase = 0;
  for (const r of noMarker) {
    const ps = [...new Set(r.b_numbers.flatMap((b) => byB.get(b) ?? []))].filter((p) => p.id !== r.id);
    if (ps.length) partner++;
    if (ps.some((p) => p.decision_text && !hasFooter(p.raw_text))) partnerHeadOnly++;
    if (ps.some((p) => p.published_date === r.published_date)) partnerSameDate++;
    if (ps.some((p) => p.case_name === r.case_name)) partnerSameCase++;
  }

  // Previous-row test: the row just before each unmarked decision's first row belongs to another key.
  // If that neighbour holds an opening with no footer, the head was filed under a different key.
  let prevHeadOnly = 0;
  const examples: string[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < rows.length; i++) {
    const rec = recordFor(rows[i]);
    if (!rec || seen.has(rec.id)) continue;
    seen.add(rec.id);
    if (!unmarkedIds.has(rec.id)) continue;
    const prev = recordFor(rows[i - 1]);
    if (prev && prev.decision_text && !hasFooter(prev.raw_text)) {
      prevHeadOnly++;
      if (examples.length < 4) {
        examples.push(`data row ${i + 1}: tail key [${rows[i].caseName} | ${rows[i].bNumberField} | ${rows[i].publishedDate}]` +
          `\n    previous key [${rows[i - 1].caseName} | ${rows[i - 1].bNumberField} | ${rows[i - 1].publishedDate}]` +
          `\n    previous ends: ${(prev.raw_text ?? '').replace(/\s+/g, ' ').slice(-160)}` +
          `\n    tail starts:   ${(rec.raw_text ?? '').replace(/\s+/g, ' ').slice(0, 160)}`);
      }
    }
  }
  console.log('\n--- orphan check');
  console.log({
    unmarked: noMarker.length,
    unmarkedStartingWithGaoUrl: noMarker.filter((r) => startsWithUrl(r.raw_text)).length,
    unmarkedEndingWithFooter: noMarker.filter((r) => hasFooter(r.raw_text)).length,
    unmarkedFragmentCounts: noMarker.reduce<Record<number, number>>((a, r) => ((a[r.raw_fragment_count] = (a[r.raw_fragment_count] ?? 0) + 1), a), {}),
    markedTotal: marked.length,
    markedWithoutFooter_headOnly: headOnly.length,
    unmarkedSharingABNumberWithAnotherRecord: partner,
    ...{ partnerIsHeadOnly: partnerHeadOnly, partnerSameDate, partnerSameCase },
    previousRowIsHeadOnly: prevHeadOnly,
  });
  for (const e of examples) console.log(e);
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

const supabase = supabaseForWrite!;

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
