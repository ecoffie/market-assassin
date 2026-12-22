/**
 * One-time backfill: populate user_notification_settings.agencies from NAICS for
 * every existing user who has NAICS but empty agencies (the slurpee never seeded
 * this field — Eric 2026-07-02). Idempotent + resumable: it only touches rows with
 * empty agencies, so re-running skips everyone already done.
 *
 * Bulk job (>1000 rows) → local runner with a concurrency pool per CLAUDE.md rule
 * #7, NOT an HTTP cron loop. Calls the LIVE public find-agencies scan (no auth) so
 * results match what the seed-on-save path produces.
 *
 * Derived agencies are inferred: they are written as 'auto_seeded' (soft boost, never the
 * hard filter) through writeAutomaticAgencies, which never overwrites a customer-confirmed
 * list and drops its guard only when a read proved the provenance column missing (#3588).
 *
 * Run:  vercel env pull .env.vercel.tmp --environment=production
 *       npx tsx scripts/backfill-agencies-from-naics.ts [--dry] [--limit=N]
 */
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import { writeAutomaticAgencies } from '../src/lib/profile/agencies-write-guard';

type Row = { user_email: string; naics_codes: unknown[]; agencies: unknown; keywords: unknown[] | null };

const DRY = process.argv.includes('--dry');
const LIMIT_ARG = process.argv.find(a => a.startsWith('--limit='));
const MAX = LIMIT_ARG ? parseInt(LIMIT_ARG.split('=')[1], 10) : Infinity;
const BASE = 'https://getmindy.ai';
// GENTLE re-run (Eric 2026-07-02): the first pass at concurrency 6 tripped
// USASpending rate limits — 794 users came back "empty" that a solo retry proved
// were recoverable. Drop to 2 concurrent + a delay between each user's scans.
const CONCURRENCY = 2;
const DELAY_MS = 700;          // pause after each user to stay under the rate limit
const AGENCIES_PER_USER = 10;

// Target ONLY custom-NAICS users (Eric 2026-07-02): people who replaced the
// pre-populated default template, not the ~7,877 who kept it. A user is "custom"
// if their NAICS includes ANY code outside this default 5-set. Default/subset-of-
// default users are skipped here (new-user seed-on-save still covers them going
// forward; Decision Makers also derives agencies on the fly).
const DEFAULT_NAICS = new Set(['541512', '541611', '541330', '541990', '561210']);
const isCustomNaics = (codes: unknown[]) => codes.map(String).some((c) => !DEFAULT_NAICS.has(c));

const clean = (v: string) => v.trim().replace(/^["']|["']$/g, '').replace(/\\n$/, '').trim();
const env = Object.fromEntries(
  fs.readFileSync('.env.vercel.tmp', 'utf8').split('\n').filter((l) => l.includes('='))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), clean(l.slice(i + 1))]; })
);
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

async function scan(body: unknown): Promise<string[]> {
  try {
    const r = await fetch(`${BASE}/api/usaspending/find-agencies`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) return [];
    const j = await r.json();
    return ((j.agencies || []) as Array<{ subAgency?: string; name?: string; parentAgency?: string }>).map((a) => (a.subAgency || a.name || a.parentAgency || '').trim()).filter(Boolean);
  } catch { return []; }
}

// KEYWORD-FIRST derivation (mirrors src/lib/app/derive-agencies-from-naics.ts):
// keyword is more precise + better covered than NAICS. Scan by keyword when the
// user has one, else fall back to NAICS.
async function derive(naics: unknown[] | null, keywords: unknown[] | null): Promise<string[]> {
  const keyword = (keywords || []).map(String).map((x) => x.trim()).filter(Boolean)[0];
  const codes = (naics || []).map(String).map((x) => x.trim()).filter(Boolean).slice(0, 3);
  const seen = new Set<string>(), out: string[] = [];
  const add = (labels: string[]) => { for (const l of labels) { const k = l.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(l); if (out.length >= AGENCIES_PER_USER) return true; } } return false; };
  if (keyword) {
    if (add(await scan({ marketFilter: { keywords: [keyword], mode: 'keyword', rankingLabel: `keyword "${keyword}"` } }))) return out;
  }
  for (const code of codes) { if (add(await scan({ naicsCode: code }))) break; }
  return out;
}

// Page through ALL rows (Supabase caps at 1000/req).
async function fetchAllTargets(): Promise<Row[]> {
  const targets: Row[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('user_notification_settings')
      .select('user_email, naics_codes, agencies, keywords')
      .not('naics_codes', 'is', null)
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    for (const r of data as Row[]) {
      const hasNaics = Array.isArray(r.naics_codes) && r.naics_codes.length > 0;
      const emptyAgencies = !Array.isArray(r.agencies) || r.agencies.length === 0;
      // Custom-NAICS only — skip users who kept the pre-populated default set.
      if (hasNaics && emptyAgencies && isCustomNaics(r.naics_codes)) targets.push(r);
    }
    if (data.length < PAGE) break;
  }
  return targets;
}

async function main() {
const targets = (await fetchAllTargets()).slice(0, MAX);
console.log(`${DRY ? '[DRY] ' : ''}Backfilling ${targets.length} users (NAICS set, agencies empty)…`);

let done = 0, seeded = 0, kept = 0, empty = 0, failed = 0;
async function worker(queue: Row[]) {
  while (queue.length) {
    const row = queue.shift()!;
    try {
      const agencies = await derive(row.naics_codes, row.keywords);
      if (agencies.length === 0) { empty++; }
      else if (DRY) { seeded++; }
      else {
        const outcome = await writeAutomaticAgencies(sb, row.user_email, { agencies, agencies_source: 'auto_seeded' });
        if (outcome === 'written') seeded++;
        else if (outcome === 'kept_confirmed' || outcome === 'no_row') kept++;
        else { failed++; console.warn(`  write fail ${row.user_email}`); }
      }
    } catch (e) { failed++; console.warn(`  derive fail ${row.user_email}: ${(e as Error).message}`); }
    if (++done % 25 === 0) console.log(`  ${done}/${targets.length} — seeded ${seeded}, kept ${kept}, empty ${empty}, failed ${failed}`);
    await new Promise((r) => setTimeout(r, DELAY_MS)); // gentle — stay under the rate limit
  }
}

const queue = [...targets];
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue)));
console.log(`\nDONE. seeded=${seeded} kept_confirmed=${kept} empty=${empty} failed=${failed} of ${targets.length}${DRY ? ' (dry — no writes)' : ''}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
