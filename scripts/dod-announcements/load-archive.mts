/**
 * Load the war.gov contract-announcement archive into dod_contract_announcements + dod_contract_awards.
 *
 *   npx tsx scripts/dod-announcements/load-archive.mts <raw dir> [--since YYYY-MM-DD]            (primary)
 *   npx tsx scripts/dod-announcements/load-archive.mts <awards.csv.gz> [--raw <dir>] [--since]  (fallback)
 *   ... --go                                                                                   (writes; see below)
 *
 * PRIMARY input: a directory of archived pages, FY*.jsonl.gz (docs/research/dod-announcements/raw/ on branch
 * claude/recompete-defense-eval). Every award paragraph is parsed by src/lib/dod-contracts/parse.ts: contractors with
 * locations (every firm of a multiple award), amount, contract numbers, buying command, work location, completion date.
 * FALLBACK: awards.csv.gz, which holds only the text before each paragraph's first comma; those fields stay null.
 * Both map through src/lib/dod-contracts/archive.ts with the email ingest's deterministic ids.
 *
 * DRY RUN BY DEFAULT: prints counts and a sample. Nothing is written.
 *
 * --go writes through the ingest store (upsert announcement, replace its awards), and refuses unless:
 *   - DOD_ARCHIVE_LOAD_CONFIRM=load-dod-archive is set in the environment, and
 *   - NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, and
 *   - the migration 20261206_dod_contract_announcements.sql has been applied (the first write fails otherwise).
 * A production write is a release step: it needs Eric's go (CLAUDE.md rule 15) and is never run by an agent.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { createClient } from '@supabase/supabase-js';
import { mapArchive, mapRawPages, type ArchiveCsvRow, type ArchivedPage, type RawPages } from '../../src/lib/dod-contracts/archive';
import { supabaseAnnouncementStore } from '../../src/lib/dod-contracts/ingest';

const CONFIRM_VALUE = 'load-dod-archive';
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const input = argv.find((a, i) => !a.startsWith('--') && !['--raw', '--since'].includes(argv[i - 1] ?? ''));
const since = flag('--since');
const go = argv.includes('--go');

if (!input) {
  console.error('usage: load-archive.mts <raw dir | awards.csv.gz> [--raw <dir>] [--since YYYY-MM-DD] [--go]');
  process.exit(2);
}
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) { console.error('--since must be YYYY-MM-DD'); process.exit(2); }

function readPages(dir: string): ArchivedPage[] {
  const pages: ArchivedPage[] = [];
  for (const f of readdirSync(dir).filter((x) => /^FY\d{4}\.jsonl\.gz$/.test(x)).sort()) {
    for (const line of gunzipSync(readFileSync(join(dir, f))).toString('utf8').split('\n')) {
      if (line.trim()) pages.push(JSON.parse(line) as ArchivedPage);
    }
  }
  return pages;
}

const rawMode = statSync(input).isDirectory();
let mapped: ReturnType<typeof mapArchive>;
let csvRows: number | null = null;
if (rawMode) {
  const pages = readPages(input);
  if (!pages.length) { console.error(`no FY*.jsonl.gz pages in ${input}`); process.exit(2); }
  const m = mapRawPages(pages, { since });
  if (m.duplicate_pages) console.log(`duplicate pages (same date and article; last copy kept): ${m.duplicate_pages}`);
  mapped = m;
} else {
  const buf = readFileSync(input);
  const text = (input.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8');
  const rows = parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true }) as ArchiveCsvRow[];
  csvRows = rows.length;
  const rawDir = flag('--raw');
  let raw: RawPages | null = null;
  if (rawDir) raw = new Map(readPages(rawDir).map((pg) => [`${pg.date}|${String(pg.article_id).trim()}`, pg.paragraphs]));
  mapped = mapArchive(rows, raw, { since });
}

const awards = [...mapped.awardsByAnnouncement.values()].flat();
const status = { parsed: 0, partial: 0, unparsed: 0 };
let withText = 0, multiple = 0, noNumber = 0, withCompletion = 0, withWhere = 0, withActivity = 0;
for (const a of awards) {
  status[a.parse_status]++;
  if (a.parser_version.endsWith('+archive')) withText++;
  if (a.multiple_award) multiple++;
  if (!a.contract_numbers.length) noNumber++;
  if (a.completion_date) withCompletion++;
  if (a.work_locations) withWhere++;
  if (a.contracting_activity) withActivity++;
}
// A date Postgres would reject (22008) aborts --go; count them in the dry run so a regression shows before any write.
const isRealDate = (d: string | null | undefined) => {
  if (d == null) return true;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return t.getUTCFullYear() === Number(m[1]) && t.getUTCMonth() === Number(m[2]) - 1 && t.getUTCDate() === Number(m[3]);
};
const invalidDates = [
  ...mapped.announcements.filter((a) => !isRealDate(a.announcement_date)).map((a) => `announcement ${a.id} ${a.announcement_date}`),
  ...awards.filter((a) => !isRealDate(a.completion_date) || !isRealDate(a.announcement_date)).map((a) => `award ${a.id} ${a.announcement_date} / ${a.completion_date}`),
];
const pct = (k: number) => `${awards.length ? ((100 * k) / awards.length).toFixed(1) : '0.0'}%`;
const dates = mapped.announcements.map((a) => a.announcement_date!).sort();
console.log(`${go ? 'WRITE' : 'DRY RUN'}: ${rawMode ? 'archived pages' : 'CSV fallback'} ${input}${since ? ` since ${since}` : ''}`);
console.log(`${csvRows !== null ? `csv rows ${csvRows}; ` : ''}announcements ${mapped.announcements.length} (${dates[0] ?? '-'} to ${dates.at(-1) ?? '-'}); awards ${awards.length}`);
console.log(`parse_status parsed ${status.parsed} / partial ${status.partial} / unparsed ${status.unparsed}; full text ${withText}; multiple-award ${multiple}; no contract number ${noNumber}`);
console.log(`completion date ${pct(withCompletion)}; work location ${pct(withWhere)}; buying command ${pct(withActivity)}`);
console.log(`invalid dates ${invalidDates.length}${invalidDates.length ? ` (first: ${JSON.stringify(invalidDates.slice(0, 5))})` : ''}`);
console.log(`skipped ${mapped.skipped.length}${mapped.skipped.length ? ` (first: ${JSON.stringify(mapped.skipped.slice(0, 3))})` : ''}`);
const sample = awards.filter((a) => a.parse_status === 'parsed').slice(-3);
for (const a of sample) {
  console.log(JSON.stringify({ id: a.id, date: a.announcement_date, component: a.component, contractors: a.contractors.map((c) => c.name), multiple_award: a.multiple_award, amount_usd: a.amount_usd, action: a.action, primary: a.primary_contract_number, numbers: a.contract_numbers.slice(0, 3), text: a.raw_text.slice(0, 120) }));
}

if (!go) {
  console.log('Nothing written. Writing needs --go, DOD_ARCHIVE_LOAD_CONFIRM and an applied migration (see the header).');
  process.exit(0);
}
if (process.env.DOD_ARCHIVE_LOAD_CONFIRM !== CONFIRM_VALUE) {
  console.error(`Refusing to write: set DOD_ARCHIVE_LOAD_CONFIRM=${CONFIRM_VALUE} to confirm this load.`);
  process.exit(1);
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('Refusing to write: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.'); process.exit(1); }

const store = supabaseAnnouncementStore(createClient(url, key) as unknown as Parameters<typeof supabaseAnnouncementStore>[0]);
let done = 0;
for (const ann of mapped.announcements) {
  await store.upsertAnnouncement(ann);
  await store.replaceAwards(ann.id, mapped.awardsByAnnouncement.get(ann.id) ?? []);
  done++;
  if (done % 100 === 0) console.log(`  ${done}/${mapped.announcements.length} announcements written`);
}
console.log(`wrote ${done} announcements, ${awards.length} awards`);
