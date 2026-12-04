/**
 * Re-pull one bounded action_date window into the awards warehouse — on the data-repair contract.
 * First use: the solicitation_identifier May–June 2026 dip (tasks/awards-solicitation-identifier-gap-2026-11-29.md).
 *
 *   npx tsx scripts/repairs/awards-window-repull.ts --from 2026-05-04 --to 2026-06-13 --dry
 *   npx tsx scripts/repairs/awards-window-repull.ts --from 2026-05-04 --to 2026-06-13 --apply --plan <hash12>
 *
 * Pre-state (hashed): the warehouse's own rows / distinct txns / rows with a solicitation_identifier in the window. A
 * window outside the weekly ingest's reach does not move on its own, so any change refuses. The source count is read
 * live at plan and at verify time (USASpending corrections can move it, so it is context, not part of the hash).
 * Apply: the existing identity-asserted ingest (`--from --to --apply`, 90-minute poll budget).
 * Expected post-state: the window holds at least USASpending's transaction count, and the solicitation_identifier
 * fill increased. Uses the `bq` CLI with the caller's gcloud login.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { runRepair, type Json } from '../../src/lib/data-repair/contract';

const PROJECT = 'market-assasin';
const AWARDS = '`market-assasin.usaspending.awards`';
const argv = process.argv.slice(2);
const val = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const log = (m: string) => console.log(`[window-repull] ${m}`);

function bqJson<T>(sql: string): T[] {
  const out = execFileSync('bq', [`--project_id=${PROJECT}`, '--location=US', 'query', '--nouse_legacy_sql', '--format=json'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
  const t = out.trim();
  return t ? JSON.parse(t) as T[] : [];
}

async function sourceCount(from: string, to: string): Promise<number> {
  const r = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_transaction_count/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filters: { time_period: [{ start_date: from, end_date: to, date_type: 'action_date' }] } }),
  });
  if (!r.ok) throw new Error(`USASpending count failed: HTTP ${r.status}`);
  const j = await r.json() as { results?: { contracts?: number; idvs?: number } };
  const n = Number(j.results?.contracts) + Number(j.results?.idvs);
  if (!Number.isFinite(n)) throw new Error('USASpending count returned no number');
  return n;
}

async function main() {
  const from = val('from');
  const to = val('to');
  if (!from || !to || !DAY.test(from) || !DAY.test(to) || to < from) throw new Error('usage: --from YYYY-MM-DD --to YYYY-MM-DD (--dry | --apply --plan <hash12>)');
  const window = `action_date BETWEEN "${from}" AND "${to}"`;
  type Pre = { [k: string]: Json; rows: number; txns: number; with_sol_id: number };
  type Post = { [k: string]: Json; window_has_source_count: boolean; sol_id_fill_increased: boolean };

  const measure = (): Pre => {
    const [r] = bqJson<{ n_rows: string; txns: string; with_sol: string }>(
      `SELECT COUNT(*) AS n_rows, COUNT(DISTINCT txn_id) AS txns, COUNTIF(solicitation_identifier IS NOT NULL) AS with_sol FROM ${AWARDS} WHERE ${window}`);
    return { rows: Number(r?.n_rows), txns: Number(r?.txns), with_sol_id: Number(r?.with_sol) };
  };
  // The plan's source count: read once at --dry (context only; not hashed into the pre-state).
  const planSource = argv.includes('--apply') ? 0 : await sourceCount(from, to);

  const code = await runRepair<Pre, Post>({
    name: `awards-window-repull-${from}-${to}`,
    async measurePre() { return measure(); },
    plan(pre) {
      return {
        filter: `awards ${window} (all award types); USASpending source count at plan time ${planSource}`,
        count: planSource,
        sample: bqJson<Json>(`SELECT txn_id, CAST(action_date AS STRING) AS action_date, awarding_agency_code, solicitation_identifier FROM ${AWARDS} WHERE ${window} AND solicitation_identifier IS NULL ORDER BY action_date, txn_id LIMIT 3`),
        expectedPost: { window_has_source_count: true, sol_id_fill_increased: true },
        payload: { from, to, pre_with_sol_id: pre.with_sol_id },
      };
    },
    async apply() {
      const r = spawnSync('npx', ['tsx', 'scripts/ingest-usaspending-awards.ts', `--from=${from}`, `--to=${to}`, '--apply'], {
        stdio: 'inherit', env: { ...process.env, BQ_AWARDS_ACQUISITION_POLL_MINUTES: process.env.BQ_AWARDS_ACQUISITION_POLL_MINUTES || '90' },
      });
      if (r.status !== 0) throw new Error(`ingest exited ${r.status} (its MERGE is identity-asserted: a failure rolls back)`);
    },
    async measurePost(plan) {
      const post = measure();
      const src = await sourceCount(from, to);
      const preSol = Number((plan.payload as { pre_with_sol_id: number }).pre_with_sol_id);
      log(`post: rows ${post.rows}, txns ${post.txns}, with solicitation_identifier ${post.with_sol_id} (was ${preSol}); USASpending now ${src}`);
      return { window_has_source_count: post.txns >= src, sol_id_fill_increased: post.with_sol_id > preSol };
    },
  }, argv, log);
  process.exit(code);
}

main().catch((e) => { console.error('[window-repull] FAILED:', e instanceof Error ? e.message : e); process.exit(1); });
