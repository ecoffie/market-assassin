/**
 * READ-ONLY: draw a seeded sample of the fixed finder's follow-on links (data_source = 'usaspending_followon_v2', #3226)
 * and gather public USAspending evidence for a HAND CHECK (option A step 2, Eric 2026-12-11). Nothing is written to the
 * database and nothing is sent.
 *
 *   npx tsx --env-file=.env.local scripts/recompete-followon-v2-sample.ts [--n 40] [--seed followon-v2-sample-v1] [--out <file>]
 *
 * Steps:
 *   1. Pinned counts: total v2 rows, and how many carry predecessor_piid (a link). Exact counts, never estimates.
 *   2. A seeded sample of --n linked rows (same seed = same sample while the population is unchanged; the population
 *      size and the sorted-id fingerprint are printed so a re-run can prove it drew from the same set).
 *   3. For each sampled link: the predecessor's own award (incumbent, end date, office, PSC/NAICS, description) and the
 *      follow-on award (winner, start, office, PSC/NAICS, description) from public USAspending, plus the call the row
 *      implies: KEPT when the winner is the predecessor's incumbent (same UEI), LOST to the named winner when both UEIs
 *      are known and differ, UNKNOWN when a lookup failed / found nothing / a UEI is missing. A follow-on whose own
 *      USAspending recipient UEI differs from the row's incumbent_uei is flagged as a WRONG candidate.
 *   4. Writes the evidence to --out, which defaults to OUTSIDE the repository (~/.mindy-private/), because rows name
 *      companies' contract outcomes in detail. Print the counts in public; keep the per-row file private.
 *
 * The hand check then marks each row: KEPT (right), LOST to the named winner (right), or WRONG (not the successor,
 * wrong winner, or overlapping award), with a one-line reason, and reports counts only on #2688.
 */
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { seededRandom } from '../src/lib/evals/gao-protest/cases';
import { CAPTURED_FOLLOW_ON_SOURCE_V2 } from '../src/lib/recompete/unverified-follow-on';
import { candidateCheck, impliedCall, parseSampleSize, summarize, summaryLine, unknownReason } from '../src/lib/recompete/followon-v2-sample-evidence';

/* eslint-disable @typescript-eslint/no-explicit-any */
const argv = process.argv.slice(2);
const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const N = parseSampleSize(arg('n', '40'));
const SEED = arg('seed', 'followon-v2-sample-v1');
const OUT = arg('out', join(homedir(), '.mindy-private', `followon-v2-sample-${new Date().toISOString().slice(0, 10)}.json`));
const API = 'https://api.usaspending.gov/api/v2';

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

async function count(filter: (q: any) => any): Promise<number> {
  const { count: n, error } = await filter(db.from('recompete_opportunities').select('contract_id', { count: 'exact', head: true }));
  if (error) throw new Error(`count failed: ${error.message}`); // unknown is never zero
  if (typeof n !== 'number') throw new Error('count returned no number');
  return n;
}

async function allLinked(): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += 999) {
    const { data, error } = await db.from('recompete_opportunities')
      .select('contract_id, piid, predecessor_piid, incumbent_name, incumbent_uei, awarding_sub_agency, awarding_office, naics_code, psc_code, period_of_performance_start, period_of_performance_current_end, description, source_url, followon_captured_at')
      .eq('data_source', CAPTURED_FOLLOW_ON_SOURCE_V2).not('predecessor_piid', 'is', null)
      .order('contract_id', { ascending: true }).range(from, from + 998);
    if (error) throw new Error(`read failed: ${error.message}`);
    if (!Array.isArray(data)) throw new Error('read returned no data and no error');
    rows.push(...data);
    if (data.length < 999) return rows;
  }
}

async function usaAward(piid: string): Promise<any | null> {
  try { return await usaAwardUnsafe(piid); } catch (e) { return { error: `fetch failed: ${(e as Error).message}` }; }
}

async function usaAwardUnsafe(piid: string): Promise<any | null> {
  const r = await fetch(`${API}/search/spending_by_award/`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filters: { award_ids: [piid], award_type_codes: ['A', 'B', 'C', 'D'] }, limit: 10,
      fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Start Date', 'End Date', 'Award Amount', 'Awarding Sub Agency', 'Awarding Office', 'NAICS', 'PSC', 'Description', 'generated_internal_id'] }),
  });
  if (!r.ok) return { error: `HTTP ${r.status}` };
  const j = (await r.json()) as { results?: any[] };
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (j.results ?? []).find((x) => norm(String(x['Award ID'])) === norm(piid)) ?? null;
}

(async () => {
  const total = await count((q) => q.eq('data_source', CAPTURED_FOLLOW_ON_SOURCE_V2));
  const linkedCount = await count((q) => q.eq('data_source', CAPTURED_FOLLOW_ON_SOURCE_V2).not('predecessor_piid', 'is', null));
  console.log(`pinned counts: ${CAPTURED_FOLLOW_ON_SOURCE_V2} rows ${total}, with a predecessor link ${linkedCount}`);
  if (!linkedCount) { console.log('No v2 links exist yet: nothing to sample.'); return; }
  const population = await allLinked();
  if (population.length !== linkedCount) throw new Error(`read ${population.length} rows but the exact count is ${linkedCount}: refusing a partial population`);
  const fingerprint = createHash('sha256').update(population.map((r) => r.contract_id).join('\n')).digest('hex').slice(0, 16);
  const rnd = seededRandom(SEED);
  const sample = population.map((r) => [rnd(), r] as const).sort((a, b) => a[0] - b[0]).slice(0, N).map(([, r]) => r);
  console.log(`population ${population.length} (fingerprint ${fingerprint}) · seed ${SEED} · sample ${sample.length}`);

  const out: any[] = [];
  for (const row of sample) {
    const [pred, fol] = [await usaAward(row.predecessor_piid), await usaAward(row.piid)];
    const call = impliedCall(pred, row.incumbent_uei);
    const candidate = candidateCheck(fol, row.incumbent_uei);
    out.push({ contract_id: row.contract_id, implied_call: call, unknown_reason: call === 'UNKNOWN' ? unknownReason(pred, fol, row.incumbent_uei) : null,
      candidate_check: candidate, follow_on_row: row, predecessor_usaspending: pred, follow_on_usaspending: fol,
      hand_check: { verdict: null, reason: null } });
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ meta: { total, linked: linkedCount, population_fingerprint: fingerprint, seed: SEED, n: sample.length, drawn_at: new Date().toISOString(),
    note: 'PRIVATE per-row evidence; report counts only. Fill hand_check.verdict with KEPT | LOST | WRONG and a reason.' }, rows: out }, null, 2));
  console.log(summaryLine(summarize(out)));
  console.log(`evidence written (private, outside the repo): ${OUT}`);
})().catch((e) => { console.error(e); process.exit(1); });
