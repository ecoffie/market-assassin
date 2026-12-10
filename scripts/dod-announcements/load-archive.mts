/**
 * Load the war.gov contract-announcement archive into dod_contract_announcements + dod_contract_awards.
 *
 *   npx tsx scripts/dod-announcements/load-archive.mts <awards.csv.gz> [--raw <dir of FY*.jsonl.gz>] [--since YYYY-MM-DD]
 *   npx tsx scripts/dod-announcements/load-archive.mts <awards.csv.gz> ... --go     (writes; see below)
 *
 * DRY RUN BY DEFAULT: reads the CSV, maps every row (src/lib/dod-contracts/archive.ts, the same deterministic ids as
 * the email ingest) and prints counts and a sample. Nothing is written.
 *
 * --go writes through the ingest store (upsert announcement, replace its awards), and refuses unless:
 *   - DOD_ARCHIVE_LOAD_CONFIRM=load-dod-archive is set in the environment, and
 *   - NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, and
 *   - the migration 20261206_dod_contract_announcements.sql has been applied (the first write fails otherwise).
 * A production write is a release step: it needs Eric's go (CLAUDE.md rule 15) and is never run by an agent.
 *
 * The CSV has only the text before each paragraph's first comma; --raw adds the full paragraph text (completion
 * date, location, buying command, every firm in a multiple award). Without --raw those fields stay null.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { createClient } from '@supabase/supabase-js';
import { mapArchive, type ArchiveCsvRow, type RawPages } from '../../src/lib/dod-contracts/archive';
import { supabaseAnnouncementStore } from '../../src/lib/dod-contracts/ingest';

const CONFIRM_VALUE = 'load-dod-archive';
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const csvPath = argv.find((a, i) => !a.startsWith('--') && !['--raw', '--since'].includes(argv[i - 1] ?? ''));
const rawDir = flag('--raw');
const since = flag('--since');
const go = argv.includes('--go');

if (!csvPath) {
  console.error('usage: load-archive.mts <awards.csv.gz> [--raw <dir>] [--since YYYY-MM-DD] [--go]');
  process.exit(2);
}
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) { console.error('--since must be YYYY-MM-DD'); process.exit(2); }

const buf = readFileSync(csvPath);
const text = (csvPath.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8');
const rows = parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true }) as ArchiveCsvRow[];

let raw: RawPages | null = null;
if (rawDir) {
  raw = new Map();
  for (const f of readdirSync(rawDir).filter((x) => /^FY\d{4}\.jsonl\.gz$/.test(x)).sort()) {
    for (const line of gunzipSync(readFileSync(join(rawDir, f))).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      const pg = JSON.parse(line) as { date: string; article_id: string; paragraphs: string[] };
      raw.set(`${pg.date}|${String(pg.article_id).trim()}`, pg.paragraphs);
    }
  }
}

const mapped = mapArchive(rows, raw, { since });
const awards = [...mapped.awardsByAnnouncement.values()].flat();
const status = { parsed: 0, partial: 0, unparsed: 0 };
let withText = 0, multiple = 0, noNumber = 0;
for (const a of awards) {
  status[a.parse_status]++;
  if (a.parser_version.endsWith('+archive')) withText++;
  if (a.multiple_award) multiple++;
  if (!a.contract_numbers.length) noNumber++;
}
const dates = mapped.announcements.map((a) => a.announcement_date!).sort();
console.log(`${go ? 'WRITE' : 'DRY RUN'}: ${csvPath}${rawDir ? ` + raw ${rawDir}` : ''}${since ? ` since ${since}` : ''}`);
console.log(`csv rows ${rows.length}; announcements ${mapped.announcements.length} (${dates[0] ?? '-'} to ${dates.at(-1) ?? '-'}); awards ${awards.length}`);
console.log(`parse_status parsed ${status.parsed} / partial ${status.partial} / unparsed ${status.unparsed}; full text ${withText}; multiple-award ${multiple}; no contract number ${noNumber}`);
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
