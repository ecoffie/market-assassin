#!/usr/bin/env npx tsx
/**
 * Fill recompete_opportunities competition fields from the BigQuery award warehouse (2026-11-29).
 * Mapping + meaning: src/lib/recompete/competition-backfill.ts. Migration: 20261129_recompete_competition_fields.sql.
 *
 * Preconditions (the script REFUSES otherwise, writing nothing):
 *   - the warehouse `awards` table has #2643's competition columns (a missing column = "not ingested yet");
 *   - with --go: the migration above is applied (the RPC exists).
 * Note: the competition columns are filled only for transactions loaded AFTER #2643's DDL (weekly MERGE / re-pulls).
 * Older awards read NULL there, so their rows classify 'unknown' — run the warehouse re-pulls first, or expect a
 * large unknown share (the dry run reports it).
 *
 * RESUMABLE: competition_checked_at IS NULL (quality_flag IS NULL) is the queue; every processed row is stamped,
 * matched or not. A BigQuery or RPC error leaves the batch UNSTAMPED for the next run — never "not competed".
 *
 *   npx tsx scripts/enrich-recompete-competition.ts                 # DRY RUN: counts + class tally + samples
 *   npx tsx scripts/enrich-recompete-competition.ts --go            # WRITE (Eric's approval; rule 11 bulk write)
 *   npx tsx scripts/enrich-recompete-competition.ts --go --limit 200000
 */
import { config } from 'dotenv';
config({ path: '.env.local', quiet: true });

import { createClient } from '@supabase/supabase-js';
import { bqQuery, BQ_TABLES } from '@/lib/bigquery/client';
import {
  buildWarehouseCompetitionSql, competitionUpdateFor, missingWarehouseColumns, tallyUpdates,
  type RecompeteCompetitionUpdate, type WarehouseCompetitionRow,
} from '@/lib/recompete/competition-backfill';

const args = process.argv.slice(2);
const GO = args.includes('--go');
const flag = (n: string, d: number) => { const i = args.indexOf(`--${n}`); return i === -1 ? d : Number(args[i + 1]) || d; };
const LIMIT = flag('limit', GO ? 5000 : 1000);
const BATCH = flag('batch', 500);
const MAX_GB = flag('max-gb', 5);

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

async function warehouseColumns(): Promise<string[]> {
  const rows = await bqQuery<{ column_name: string }>({
    query: "SELECT column_name FROM `market-assasin.usaspending.INFORMATION_SCHEMA.COLUMNS` WHERE table_name = 'awards'",
  });
  return rows.map((r) => r.column_name);
}

async function fetchUnchecked(limit: number): Promise<string[]> {
  const PAGE = 1000;
  const out: string[] = [];
  for (let from = 0; out.length < limit; from += PAGE) {
    const { data, error } = await db.from('recompete_opportunities').select('contract_id')
      .is('quality_flag', null).is('competition_checked_at', null)
      .order('contract_id').range(from, from + PAGE - 1);
    if (error) throw new Error(`fetch unchecked: ${error.message}`);
    if (!data?.length) break;
    out.push(...data.map((d: { contract_id: string }) => d.contract_id));
    if (data.length < PAGE) break;
  }
  return out.slice(0, limit);
}

async function main() {
  const missing = missingWarehouseColumns(await warehouseColumns());
  if (missing.length) {
    throw new Error(`refusing: the warehouse awards table lacks ${missing.join(', ')} — apply #2643's competition columns (and re-pull) first`);
  }
  const { count, error } = await db.from('recompete_opportunities').select('contract_id', { count: 'exact', head: true })
    .is('quality_flag', null).is('competition_checked_at', null);
  if (error) throw new Error(`count unchecked (is the migration applied?): ${error.message}`);
  console.log(`\n  Recompete competition fields — ${GO ? 'WRITE (--go)' : 'DRY RUN (no writes)'} · limit ${LIMIT} · batch ${BATCH}`);
  console.log(`  unchecked rows remaining: ${count === null ? 'UNKNOWN' : count.toLocaleString()}\n`);

  const ids = await fetchUnchecked(LIMIT);
  if (!ids.length) { console.log('  nothing to do.'); return; }
  const nowIso = new Date().toISOString();
  const all: RecompeteCompetitionUpdate[] = [];
  let failed = 0;
  let written = 0;

  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    let rows: WarehouseCompetitionRow[];
    try {
      rows = await bqQuery<WarehouseCompetitionRow>({
        query: buildWarehouseCompetitionSql(BQ_TABLES.awards),
        params: { ids: chunk },
        maximumBytesBilled: String(MAX_GB * 1024 ** 3),
      });
    } catch (e) {
      failed += chunk.length;
      console.error(`  ⚠ batch ${i} BigQuery error (left unstamped): ${(e as Error).message}`);
      continue;
    }
    const byId = new Map(rows.map((r) => [r.award_id, r]));
    const updates = chunk.map((id) => competitionUpdateFor(id, byId.get(id), nowIso));
    all.push(...updates);
    if (GO) {
      const { data, error: rpcErr } = await db.rpc('bulk_update_recompete_competition', { rows: updates });
      if (rpcErr) { failed += updates.length; console.error(`  ⚠ batch ${i} RPC error (left unstamped): ${rpcErr.message}`); continue; }
      if (data !== updates.length) console.error(`  ⚠ batch ${i}: RPC updated ${data} of ${updates.length}`);
      written += Number(data) || 0;
    }
    process.stdout.write(`\r  processed ${Math.min(i + BATCH, ids.length)}/${ids.length}…`);
  }

  const t = tallyUpdates(all);
  console.log(`\n\n  ── ${GO ? 'WROTE' : 'WOULD WRITE (dry)'} ──`);
  console.log(`  checked ${t.checked} · matched in warehouse ${t.matched} · unmatched ${t.unmatched} (stay unknown, no source)`);
  console.log(`  competed ${t.competed} · not_competed ${t.not_competed} · matched-but-unknown ${t.unknown_matched}`);
  console.log(`  with offers reported ${t.with_offers} (1–2 offers: ${t.one_or_two_offers}) · orders with a fair-opportunity code ${t.orders_with_fair_opportunity_code}`);
  console.log(`  failed (left for retry) ${failed}${GO ? ` · rows updated ${written}` : ''}`);
  console.log('\n  sample:');
  for (const u of all.filter((x) => x.competition_fields_source).slice(0, 5)) console.log('   ', JSON.stringify(u));
  if (!GO) console.log('\n  DRY RUN — nothing written. --go only after Eric approves this scope and the migration is applied.\n');
}

main().then(() => process.exit(0)).catch((e) => { console.error('\nenrich-recompete-competition FAILED:', (e as Error).message); process.exit(1); });
