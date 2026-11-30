/**
 * Remove the duplicated awards transactions (one keeper per txn_id), pinned and verified — on the data-repair contract.
 * Logic + keeper rule: src/lib/awards-ingest/dup-txn-cleanup.ts · contract: src/lib/data-repair/contract.ts.
 * Runbook: tasks/awards-repull-runbook-2026-11-29.md (STEP 2b).
 *
 *   npx tsx scripts/awards-dup-txn-cleanup.ts --dry                    # measure + plan + plan file + hash (writes nothing)
 *   npx tsx scripts/awards-dup-txn-cleanup.ts --apply --plan <hash12>  # Eric-approved plan only; refuses on any drift
 *
 * Pre-state (hashed into the plan): the pinned pairs and their row fingerprints, the double-counted dollars, the
 * classes, and the chosen keepers (including USASpending's current date for each redated pair). The apply re-derives
 * all of it and refuses if anything moved. Post-state: exactly 140 rows for the pinned ids and 0 duplicated txn_ids.
 * Uses the `bq` CLI with the caller's gcloud login; USASpending is read only for the redated pairs.
 */
import { execFileSync } from 'node:child_process';
import {
  APPROVED, chooseKeepers, droppedExtra, sampleRows, stripRowJson, dupCleanupScript, dupSelectionSql, sourceTransactionId, verifyDupPopulation,
  type DupPair, type DupRow, type Keeper,
} from '../src/lib/awards-ingest/dup-txn-cleanup';
import { runRepair, sha, type Json, type RepairPlan } from '../src/lib/data-repair/contract';

const PROJECT = 'market-assasin';
const AWARDS = '`market-assasin.usaspending.awards`';
const log = (m: string) => console.log(`[dup-cleanup] ${m}`);

function bqJson<T>(sql: string): T[] {
  const out = execFileSync('bq', [`--project_id=${PROJECT}`, '--location=US', 'query', '--nouse_legacy_sql', '--format=json', '--max_rows=100000'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 });
  const t = out.trim();
  return t ? JSON.parse(t) as T[] : [];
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
    if (!body) return null;
    const hits = (body.results ?? []).filter((t) => t.id === want);
    if (hits.length > 1) return null;
    if (hits.length === 1) return hits[0].action_date;
    if (!body.page_metadata?.hasNext) return null;
  }
  return null;
}

interface Pre { [k: string]: Json; dup_keys: number; extra_obligation: string; classes: Record<string, number>; pairs_fp: string; keepers_fp: string; dropped_extra: number }

let derived: { pairs: DupPair[]; keepers: Keeper[] } | null = null;

const idList = (pairs: Array<{ txn_id: string }>) => pairs.map((p) => `'${p.txn_id}'`).join(', ');

async function main() {
const code = await runRepair<Pre, { rows_for_pinned: number; dup_keys_remaining: number }>({
  name: 'awards-dup-txn-cleanup',
  async measurePre() {
    const v = verifyDupPopulation(bqJson<DupRow>(dupSelectionSql(AWARDS)));
    const redated = v.pairs.filter((p) => p.cls === 'redated');
    const dates = new Map<string, string | null>();
    for (const p of redated) dates.set(p.txn_id, await sourceActionDate(p.award_id, p.txn_id));
    const keepers = chooseKeepers(v.pairs, dates);
    // No copy may be dropped while holding a value its keeper lacks (JOB 34b: exec_* on only one copy). Refuse otherwise.
    const lost = droppedExtra(v.pairs, keepers);
    if (lost.length) {
      throw new Error(`refused: dropped_extra = ${lost.length} pair(s) would lose data (empty in the keeper, or a different value), e.g. ${lost.slice(0, 3).map((l) => `${l.txn_id} [missing: ${l.columns.join(', ') || '-'}; conflicting: ${l.conflicts.join(', ') || '-'}]`).join('; ')}`);
    }
    derived = { pairs: stripRowJson(v.pairs), keepers };
    const pairsFp = sha(v.pairs.map((p) => `${p.txn_id}:${p.rows.map((r) => r.row_fp).sort().join('/')}`).sort().join('|'));
    const keepersFp = sha(keepers.map((k) => `${k.txn_id}:${k.keep_fp}:${k.source_action_date ?? ''}`).sort().join('|'));
    return { dup_keys: v.pairs.length, extra_obligation: v.extraObligation, classes: v.classes, pairs_fp: pairsFp, keepers_fp: keepersFp, dropped_extra: 0 };
  },
  plan(pre) {
    const { pairs, keepers } = derived!;
    const sample = pairs.slice(0, 3).map((p) => ({
      txn_id: p.txn_id, class: p.cls,
      rows: sampleRows(p, keepers.find((k) => k.txn_id === p.txn_id)!),
    })) as Json[];
    return {
      filter: `awards txn_id stored more than once; must be exactly ${APPROVED.dupKeys} pairs and $${APPROVED.extraObligation} double-counted`,
      count: pre.dup_keys,
      sample,
      expectedPost: { rows_for_pinned: pre.dup_keys, dup_keys_remaining: 0 },
      payload: { pairs: pairs as unknown as Json, keepers: keepers as unknown as Json },
    };
  },
  async apply(plan: RepairPlan) {
    const p = plan.payload as unknown as { pairs: DupPair[]; keepers: Keeper[] };
    execFileSync('bq', [`--project_id=${PROJECT}`, '--location=US', 'query', '--nouse_legacy_sql'],
      { input: dupCleanupScript(AWARDS, p.pairs, p.keepers), stdio: ['pipe', 'inherit', 'inherit'] });
  },
  async measurePost(plan: RepairPlan) {
    const p = plan.payload as unknown as { pairs: DupPair[] };
    const years = [...new Set(p.pairs.flatMap((x) => x.rows.map((r) => Number(r.fiscal_year))))].join(', ');
    const [a] = bqJson<{ n: string }>(`SELECT COUNT(*) AS n FROM ${AWARDS} WHERE fiscal_year IN (${years}) AND txn_id IN (${idList(p.pairs)})`);
    const [b] = bqJson<{ n: string }>(`SELECT COUNT(*) AS n FROM (SELECT txn_id FROM ${AWARDS} WHERE txn_id IS NOT NULL AND txn_id != '' GROUP BY txn_id HAVING COUNT(*) > 1)`);
    return { rows_for_pinned: Number(a?.n), dup_keys_remaining: Number(b?.n) };
  },
}, process.argv.slice(2), log);

if (code === 0 && process.argv.includes('--apply')) log('next: rebuild the derived recipients tables (rebuild-recipients-from-awards.sql) so they stop inheriting the double count');
process.exit(code);
}

main().catch((e) => { console.error('[dup-cleanup] FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
