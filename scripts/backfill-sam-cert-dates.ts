#!/usr/bin/env tsx
/**
 * BACKFILL certification currency + purpose-of-registration from the ARCHIVED SAM extract.
 *
 * WHY A LOCAL RUNNER: >1000 rows, so this is a local `tsx` job with a batched writer, not an
 * HTTP cron in a loop. It reads the SAME cached extract the audit measured against, so the
 * result is reproducible and needs no live SAM key (all four are dead or throttled).
 *
 * WHAT IT WRITES — additive only:
 *   certification_records   jsonb  [{certification_type, source_code, certification_expires_on,
 *                                    certification_status}]
 *   purpose_of_registration text   Z1|Z2|Z3|Z4|Z5
 *
 * ⚠️ `certifications[]` IS NOT TOUCHED. It stays the has/had compatibility field. This backfill
 * only makes "is it CURRENTLY VALID" answerable; no eligibility logic reads the new column yet.
 *
 * ⚠️ `asOf` IS THE SNAPSHOT DATE, NOT TODAY. Evaluating a 2026-08-02 extract against today
 * would silently age certifications that were current when the snapshot was taken. The stored
 * status is "as of the snapshot", and the snapshot date rides along in provenance.
 *
 * ⚠️ THREE STATES SURVIVE THE WRITE. `unknown` (no date in source — 89% of HUBZone) must never
 * be stored as `current`. A row with no SBA-certified token gets `[]`, not null: an empty array
 * means "we looked and there are none", null means "not yet backfilled".
 *
 *   npx tsx scripts/backfill-sam-cert-dates.ts            # DRY RUN — counts only, no writes
 *   npx tsx scripts/backfill-sam-cert-dates.ts --go       # write
 *   npx tsx scripts/backfill-sam-cert-dates.ts --go --limit 5000
 */
// ⚠️ `import 'dotenv/config'` loads `.env`, NOT `.env.local` — which is where this repo's
// SUPABASE_* and DATABASE_URL actually live. Loading the wrong file fails with the misleading
// "supabaseUrl is required" rather than "no env file".
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
// `unzipper` ships no type declarations and has no @types package. Every OTHER extract script
// in this repo is .mjs, which is why none of them hit this — this is the first .ts one.
// Declared locally with just the surface we use, rather than adding a dependency or widening
// the module to `any`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const unzipper = require('unzipper') as {
  Open: { file(path: string): Promise<{ files: Array<{ path: string; stream(): NodeJS.ReadableStream }> }> };
};
import { createClient } from '@supabase/supabase-js';
import { parseCertifications, type CertificationRecord } from '../src/lib/sam/certification-dates';

dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env.local') });

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(k);
  return i > -1 ? process.argv[i + 1] : d;
};
const GO = process.argv.includes('--go');
const OVERWRITE = process.argv.includes('--overwrite');
const ZIP = arg('--file', '/tmp/sam-extract/SAM_PUBLIC_MONTHLY_V2_20260802.ZIP')!;
const LIMIT = Number(arg('--limit', '0'));
const BATCH = 500;

/** True only for real Gregorian calendar dates (handles leap years and rejects impossible dates like month 13 or Feb 29 on non-leap years). */
export function isValidCalendarDate(isoDate: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** The snapshot date encoded in the filename (or explicit --as-of YYYY-MM-DD) — validates a real calendar date and fails closed, never falling back to today. */
export function snapshotDateFrom(zip: string, explicitAsOf?: string): string {
  if (explicitAsOf !== undefined) {
    if (!isValidCalendarDate(explicitAsOf)) {
      throw new Error(`Invalid --as-of date ${explicitAsOf}: expected a valid calendar date YYYY-MM-DD`);
    }
    return explicitAsOf;
  }
  const base = zip.split('/').pop() || zip;
  const m = base.match(/(\d{4})(\d{2})(\d{2})/);
  if (!m) {
    throw new Error(`Cannot determine snapshot date from ${base}; pass --as-of YYYY-MM-DD`);
  }
  const candidate = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isValidCalendarDate(candidate)) {
    throw new Error(`Invalid snapshot date ${candidate} in ${base}: expected a valid calendar date YYYY-MM-DD`);
  }
  return candidate;
}
const AS_OF = snapshotDateFrom(ZIP, arg('--as-of'));

let _supabase: ReturnType<typeof createClient> | null = null;
function getSupabase() {
  if (_supabase) return _supabase;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('  ✗ --go requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local');
    process.exit(1);
  }
  _supabase = createClient(url, key);
  return _supabase;
}

const PURPOSE = 6, UEI = 0, CERTS = 117;

export interface Row {
  uei: string;
  certification_records: CertificationRecord[];
  purpose_of_registration: string | null;
}

export function parseExtractLine(line: string, asOf: string): { row: Row | null; truncated?: boolean } {
  if (!line.includes('|')) return { row: null };
  const f = line.split('|');
  // Require the full column count through CERTS (field 117): a truncated line would pass
  // undefined into parseCertifications and falsely overwrite existing certs with [].
  if (f.length <= CERTS) return { row: null, truncated: f.length >= 35 };
  const uei = (f[UEI] || '').trim();
  if (!/^[A-Z0-9]{12}$/i.test(uei)) return { row: null };
  const records = parseCertifications(f[CERTS], asOf);
  const purpose = (f[PURPOSE] || '').trim() || null;
  if (!records.length && !purpose) return { row: null };
  return { row: { uei, certification_records: records, purpose_of_registration: purpose } };
}

export function classifyUpdateOutcome(res: { error: { message: string } | null; data: unknown[] | null }):
  | { kind: 'failed'; message: string }
  | { kind: 'unmatched' }
  | { kind: 'written' } {
  if (res.error) return { kind: 'failed', message: res.error.message };
  // Missing returning payload (data: null) is UNKNOWN, never 0 matches.
  if (!Array.isArray(res.data)) return { kind: 'failed', message: 'update returning payload unknown (data is null)' };
  const matched = res.data.length;
  if (matched === 0) return { kind: 'unmatched' };
  return { kind: 'written' };
}

const tally = { current: 0, expired: 0, unknown: 0 };
const purposeTally: Record<string, number> = {};
let scanned = 0, truncated = 0, withCert = 0, queued = 0, written = 0, failed = 0, unmatched = 0, retried = 0;

async function flush(batch: Row[]): Promise<void> {
  if (!batch.length) return;
  if (!GO) { queued += batch.length; return; }

  // ⚠️ UPDATE, NOT UPSERT. The first full run used `upsert(..., { onConflict: 'uei' })` and
  // wrote ZERO rows: all 895,429 failed with
  //     null value in column "legal_business_name" violates not-null constraint
  // PostgREST's upsert sends a full INSERT and only resolves the conflict afterwards, so the
  // NOT NULL check fires on columns this backfill deliberately does not supply. Proven on a
  // single row that certainly exists: upsert FAILED, update succeeded.
  //
  // `update` is also the correct SEMANTIC. This job ENRICHES rows that already exist; it must
  // never create an entity. If a UEI is not in the mirror, writing nothing is the right answer,
  // and `matched` below records how many actually landed rather than assuming.
  //
  // Idempotence is unaffected: setting the same two columns to the same values is idempotent by
  // construction, so a re-run is safe.
  // ⚠️ RETRY TRANSIENT FAILURES. Two full runs each reported exactly 85 `TypeError: fetch
  // failed` — a stable COUNT, which initially read like a deterministic data problem. It is
  // not: writing one of those rows individually succeeds. They are connection drops under
  // 500-way concurrency, and a different 85 fail each run, so a plain re-run repairs nothing
  // (measured: the DB count was byte-identical at 887,227 after the second pass).
  //
  // Without this, "failed: 85" is permanent and the backfill can never close at zero.
  const supabase = getSupabase();
  const attempt = async (row: Row) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q = (supabase as any)
      .from('sam_entities')
      // INT-005 is about counting a RETURNING payload as a WRITE TOTAL across a large matching
      // set. Here the update is scoped by `.eq('uei', ...)` and uei is UNIQUE, so it affects at
      // most ONE row: the count is 0-or-1, used only to tell "written" from "uei not in the
      // mirror". Marker must sit within two lines of the mutation — that is the gate's window.
      // truncation-ok: UPDATE scoped by unique uei — payload is at most 1 row, cannot be capped
      .update({
        certification_records: row.certification_records,
        purpose_of_registration: row.purpose_of_registration,
      })
      .eq('uei', row.uei);
    // By default, never overwrite rows already populated by a newer extract (replay safety).
    if (!OVERWRITE) {
      q = q.is('certification_records', null);
    }
    return q
      // This is the RETURNING clause of an UPDATE already bounded to ONE row by
      // .eq('uei', ...) — uei is unique (it was the conflict target of the original upsert),
      // so the 1,000-row cap cannot apply. The count is read only to distinguish "matched and
      // written" from "uei not in the mirror" (unmatched), which is a coverage fact, not an
      // error. The marker below must sit on the IMMEDIATELY preceding line: the gate checks
      // only that line and the select's own.
      // unranged-ok: RETURNING clause of an UPDATE scoped by unique uei — at most 1 row
      .select('uei');
  };

  const results = await Promise.all(batch.map(async (row) => {
    let last: { error: { message: string } | null; data: unknown[] | null } = { error: null, data: null };
    for (let tries = 0; tries < 3; tries++) {
      last = await attempt(row) as typeof last;
      if (!last.error) break;
      // Only a network-shaped error is worth retrying; a constraint violation would just fail
      // again three times and hide the real cause.
      if (!/fetch failed|network|ECONNRESET|socket/i.test(last.error.message)) break;
      await new Promise((r) => setTimeout(r, 150 * (tries + 1)));
      retried += 1;
    }
    return classifyUpdateOutcome(last);
  }));

  for (const r of results) {
    if (r.kind === 'failed') {
      // COUNT failures, never swallow them. A silent partial backfill that prints success is
      // the exact failure this codebase has been bitten by before.
      failed += 1;
      if (failed <= 5) console.error(`  ✗ row failed: ${r.message.slice(0, 120)}`);
      continue;
    }
    if (r.kind === 'unmatched') { unmatched += 1; continue; }   // UEI not in the mirror (or already populated) — not an error
    written += 1;
  }
}

// Wrapped in main(): the tsx CJS transform does not support top-level await.
async function main(): Promise<void> {
  const dir = await unzipper.Open.file(ZIP);
  const entry = dir.files.find((e) => /\.dat$/i.test(e.path));
  if (!entry) { console.error(`  ✗ no .dat entry in ${ZIP}`); process.exit(1); }

  console.log(`\n  extract: ${ZIP.split('/').pop()}`);
  console.log(`  asOf:    ${AS_OF}  (snapshot date, NOT today)`);
  console.log(`  mode:    ${GO ? 'WRITE' : 'DRY RUN — no writes'}\n`);

  let batch: Row[] = [];
  const rl = createInterface({ input: entry.stream(), crlfDelay: Infinity });
  for await (const line of rl) {
    if (LIMIT && scanned >= LIMIT) break;
    if (!line.includes('|')) continue;
    scanned++;

    const parsed = parseExtractLine(line, AS_OF);
    if (parsed.truncated) { truncated++; continue; }
    if (!parsed.row) continue;

    for (const r of parsed.row.certification_records) tally[r.certification_status]++;
    if (parsed.row.certification_records.length) withCert++;
    if (parsed.row.purpose_of_registration) {
      purposeTally[parsed.row.purpose_of_registration] = (purposeTally[parsed.row.purpose_of_registration] || 0) + 1;
    }

    batch.push(parsed.row);
    if (batch.length >= BATCH) { await flush(batch); batch = []; }
  }
  await flush(batch);

  console.log(`  scanned lines:            ${scanned.toLocaleString()}`);
  console.log(`  truncated lines skipped:  ${truncated.toLocaleString()}`);
  console.log(`  firms with a cert token:  ${withCert.toLocaleString()}`);
  console.log(`\n  certification_status distribution:`);
  for (const k of ['current', 'expired', 'unknown'] as const) {
    console.log(`    ${k.padEnd(9)} ${String(tally[k]).toLocaleString().padStart(8)}`);
  }
  console.log(`\n  purpose_of_registration distribution:`);
  for (const [k, v] of Object.entries(purposeTally).sort((a, b) => b[1] - a[1])) {
    console.log(`    ${k.padEnd(4)} ${String(v).toLocaleString().padStart(8)}  ${((v / scanned) * 100).toFixed(1)}%`);
  }
  console.log(GO
    ? `\n  written: ${written.toLocaleString()}  unmatched: ${unmatched.toLocaleString()}  retried: ${retried.toLocaleString()}  failed: ${failed.toLocaleString()}\n`
    : `\n  would write: ${queued.toLocaleString()} row(s). Re-run with --go.\n`);
  process.exit(failed ? 1 : 0);
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  main().catch((err) => { console.error('  ✗', err); process.exit(1); });
}
