/**
 * Remove the duplicated awards transactions (one keeper per txn_id), pinned and verified.
 * Logic + keeper rule: src/lib/awards-ingest/dup-txn-cleanup.ts. Runbook: tasks/awards-repull-runbook-2026-11-29.md.
 *
 *   npx tsx scripts/awards-dup-txn-cleanup.ts            # DRY RUN: re-derive, verify, choose keepers, print + save the SQL
 *   npx tsx scripts/awards-dup-txn-cleanup.ts --apply    # run the ONE transaction (Eric's approval; production write)
 *
 * Uses the `bq` CLI with the caller's gcloud login (as the ingest script does). USASpending is read only for the
 * redated pairs, one public request per award. Refuses — writing nothing — unless the duplicate set is exactly the
 * approved population (140 txn_ids × 2, $38,462,048.71 double-counted) and every redated pair has exactly one copy
 * matching USASpending's current action_date.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPROVED, chooseKeepers, dupCleanupScript, dupSelectionSql, sourceTransactionId, verifyDupPopulation, type DupRow,
} from '../src/lib/awards-ingest/dup-txn-cleanup';

const PROJECT = 'market-assasin';
const AWARDS = '`market-assasin.usaspending.awards`';
const APPLY = process.argv.includes('--apply');
const log = (m: string) => console.log(`[dup-cleanup] ${m}`);

function bqJson<T>(sql: string): T[] {
  const out = execFileSync('bq', [`--project_id=${PROJECT}`, '--location=US', 'query', '--nouse_legacy_sql', '--format=json', '--max_rows=100000'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 });
  const trimmed = out.trim();
  return trimmed ? JSON.parse(trimmed) as T[] : [];
}

async function sourceActionDate(awardId: string, txnId: string): Promise<string | null> {
  const want = sourceTransactionId(txnId);
  for (let page = 1; page <= 20; page++) {
    let body: { results?: Array<{ id: string; action_date: string }>; page_metadata?: { hasNext?: boolean } } | null = null;
    for (let attempt = 0; attempt < 3 && !body; attempt++) {
      try {
        const r = await fetch('https://api.usaspending.gov/api/v2/transactions/', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ award_id: awardId, page, limit: 5000, sort: 'action_date', order: 'asc' }),
        });
        if (r.ok) body = await r.json();
      } catch { /* retry */ }
      if (!body) await new Promise((s) => setTimeout(s, 1500 * (attempt + 1)));
    }
    if (!body) return null; // a failed lookup is not an answer — chooseKeepers refuses
    const hits = (body.results ?? []).filter((t) => t.id === want);
    if (hits.length > 1) return null;
    if (hits.length === 1) return hits[0].action_date;
    if (!body.page_metadata?.hasNext) return null;
  }
  return null;
}

async function main() {
  log(APPLY ? 'MODE: APPLY (one BigQuery transaction)' : 'MODE: DRY RUN (nothing is written)');
  const rows = bqJson<DupRow>(dupSelectionSql(AWARDS));
  const v = verifyDupPopulation(rows);
  log(`selection matches the approved population: ${v.pairs.length} txn_ids × 2 · double-counted $${v.extraObligation} (approved $${APPROVED.extraObligation})`);
  log(`classes: ${Object.entries(v.classes).map(([k, n]) => `${k} ${n}`).join(' · ')}`);

  const redated = v.pairs.filter((p) => p.cls === 'redated');
  const sourceDates = new Map<string, string | null>();
  for (const p of redated) sourceDates.set(p.txn_id, await sourceActionDate(p.award_id, p.txn_id));
  log(`USASpending lookups for ${redated.length} redated pair(s): ${[...sourceDates.values()].filter(Boolean).length} answered`);
  const keepers = chooseKeepers(v.pairs, sourceDates);

  for (const p of v.pairs.slice(0, 3).concat(redated.slice(0, 2))) {
    const k = keepers.find((x) => x.txn_id === p.txn_id)!;
    log(`sample ${p.cls} ${p.txn_id}`);
    for (const r of p.rows) log(`   ${r.row_fp === k.keep_fp ? 'KEEP  ' : 'DELETE'} fy=${r.fiscal_year} action_date=${r.action_date} mod=${r.mod_number} obligation=${r.obligation}${k.source_action_date ? ` (source action_date ${k.source_action_date})` : ''}`);
  }

  const sql = dupCleanupScript(AWARDS, v.pairs, keepers);
  const dir = mkdtempSync(join(tmpdir(), 'dup-cleanup-'));
  const sqlPath = join(dir, 'dup-cleanup.sql');
  writeFileSync(sqlPath, sql);
  log(`transaction SQL saved for review: ${sqlPath} (deletes ${v.pairs.length * 2} rows, re-inserts ${v.pairs.length} keepers)`);

  if (!APPLY) { log('DRY RUN complete — nothing written. Re-run with --apply only after Eric approves these numbers.'); return; }

  execFileSync('bq', [`--project_id=${PROJECT}`, '--location=US', 'query', '--nouse_legacy_sql'], { input: sql, stdio: ['pipe', 'inherit', 'inherit'] });
  const left = bqJson<{ dup_keys: string }>(`SELECT COUNT(*) AS dup_keys FROM (SELECT txn_id FROM ${AWARDS} WHERE txn_id IS NOT NULL AND txn_id != '' GROUP BY txn_id HAVING COUNT(*) > 1)`);
  log(`committed. duplicated txn_ids remaining in awards: ${left[0]?.dup_keys ?? 'UNKNOWN'} (expected 0)`);
  log('next: rebuild the derived recipients tables (rebuild_recipients step) so they stop inheriting the double count');
}

main().catch((e) => { console.error('[dup-cleanup] FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
