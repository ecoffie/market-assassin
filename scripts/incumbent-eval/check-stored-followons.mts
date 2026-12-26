/**
 * READ-ONLY check of Mindy's stored follow-on links (recompete_opportunities rows with predecessor_piid set).
 * Data Core harness plan, phase 0. A LOCAL job: it reads the production database (.env.local) and writes nothing to it.
 *
 *   npx tsx --env-file=.env.local scripts/incumbent-eval/check-stored-followons.mts --dry-run
 *   npx tsx --env-file=.env.local scripts/incumbent-eval/check-stored-followons.mts [--per-stratum 20] [--seed stored-followons-v1] [--out <file>]
 *
 * - --dry-run: exact counts of linked rows by data_source, then exits. Nothing is read beyond the counts, nothing written.
 * - Real run: every linked row and its parent row are checked with the deterministic checks in
 *   src/lib/recompete/stored-followon-checks.ts (self-link, unusable PIID, follow-on starting well before the parent ended,
 *   sub-agency or NAICS subsector mismatch, one follow-on linked to several parents). Prints counts by stratum (legacy vs
 *   v2) and by check, then a seeded stratified sample for the monthly HAND CHECK.
 * - Output goes OUTSIDE the repository by default (~/.mindy-private/), because rows come from the production database:
 *   the JSON holds the per-row results and the sample; <out>.meta.json holds git sha, row counts and the output's sha256
 *   (the harness's local-job convention). Post counts only in public.
 * - Unknown is never zero: a failed or partial read aborts; a check without data is "unknown", never "pass".
 */
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CHECKS, checkRow, duplicateCounts, stratifiedSample, summarizeStrata, verdict, type ParentRow, type StoredLinkRow } from '../../src/lib/recompete/stored-followon-checks';

/* eslint-disable @typescript-eslint/no-explicit-any */
const argv = process.argv.slice(2);
const KNOWN = new Set(['--dry-run', '--per-stratum', '--seed', '--out']);
for (const a of argv) if (a.startsWith('--') && !KNOWN.has(a)) { console.error(`unknown flag ${a}`); process.exit(2); }
const val = (k: string): string | undefined => { const i = argv.indexOf(`--${k}`); if (i < 0) return undefined; const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) { console.error(`--${k} needs a value`); process.exit(2); } return v; };
const DRY = argv.includes('--dry-run');
const perRaw = val('per-stratum') ?? '20';
const PER = Number(perRaw);
if (!Number.isInteger(PER) || PER < 1 || PER > 200) { console.error(`--per-stratum must be a whole number 1..200 (got "${perRaw}")`); process.exit(2); }
const SEED = val('seed') ?? 'stored-followons-v1';
const OUT = val('out') ?? join(homedir(), '.mindy-private', `stored-followons-${new Date().toISOString().slice(0, 10)}.json`);

const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing: run with --env-file=.env.local (a local job)'); process.exit(2); }
const db = createClient(url, key, { auth: { persistSession: false } });
const PAGE = 999;
const normPiid = (s: unknown) => (typeof s === 'string' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');

async function linkedCounts(): Promise<Record<string, number>> {
  const sources = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('recompete_opportunities').select('data_source').not('predecessor_piid', 'is', null).order('contract_id').range(from, from + PAGE - 1);
    if (error || !Array.isArray(data)) throw new Error(`read failed: ${error?.message ?? 'no data'}`);
    for (const r of data) sources.add(String((r as any).data_source ?? '(none)'));
    if (data.length < PAGE) break;
  }
  const out: Record<string, number> = {};
  for (const s of [...sources].sort()) {
    const q = db.from('recompete_opportunities').select('contract_id', { count: 'exact', head: true }).not('predecessor_piid', 'is', null);
    const { count, error } = await (s === '(none)' ? q.is('data_source', null) : q.eq('data_source', s));
    if (error || typeof count !== 'number') throw new Error(`count failed for ${s}: ${error?.message ?? 'no count'}`);
    out[s] = count;
  }
  return out;
}

async function allLinks(): Promise<StoredLinkRow[]> {
  const rows: StoredLinkRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('recompete_opportunities')
      .select('contract_id, piid, predecessor_piid, data_source, incumbent_uei, awarding_sub_agency, naics_code, psc_code, period_of_performance_start')
      .not('predecessor_piid', 'is', null).order('contract_id').range(from, from + PAGE - 1);
    if (error || !Array.isArray(data)) throw new Error(`read failed: ${error?.message ?? 'no data'}`);
    rows.push(...(data as StoredLinkRow[]));
    if (data.length < PAGE) return rows;
  }
}

async function parentsFor(piids: string[]): Promise<Map<string, ParentRow>> {
  const m = new Map<string, ParentRow>();
  for (let i = 0; i < piids.length; i += 200) {
    const chunk = piids.slice(i, i + 200);
    const { data, error } = await db.from('recompete_opportunities').select('piid, awarding_sub_agency, naics_code, psc_code, period_of_performance_start, period_of_performance_current_end').in('piid', chunk);
    if (error || !Array.isArray(data)) throw new Error(`parent read failed: ${error?.message ?? 'no data'}`);
    for (const p of data as ParentRow[]) {
      const k = normPiid(p.piid), prev = m.get(k);
      // Several rows can share a PIID: keep the latest end date (the parent as last known).
      if (!prev || String(p.period_of_performance_current_end ?? '') > String(prev.period_of_performance_current_end ?? '')) m.set(k, p);
    }
  }
  return m;
}

const counts = await linkedCounts();
const total = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`linked rows (exact): ${total} · ${Object.entries(counts).map(([s, n]) => `${s} ${n}`).join(' · ')}`);
if (DRY) { console.log(`DRY RUN: would check all ${total} links and their parents, sample up to ${PER} per stratum (seed ${SEED}), write ${OUT}. Nothing read beyond counts, nothing written.`); process.exit(0); }

const links = await allLinks();
if (links.length !== total) throw new Error(`partial read: ${links.length} rows read, ${total} counted. Refusing to report on a partial population.`);
const parents = await parentsFor([...new Set(links.map((r) => r.predecessor_piid).filter((p): p is string => !!p))]);
const strata = summarizeStrata(links, parents);
const dup = duplicateCounts(links);
const perRow = links.map((r) => { const res = checkRow(r, parents.get(normPiid(r.predecessor_piid)) ?? null, dup.get(normPiid(r.piid)) ?? 0); return { ...r, checks: res, verdict: verdict(res) }; });
const sample = stratifiedSample(perRow, PER, SEED).map((r) => ({ ...r, hand_check: null as null | 'right' | 'wrong', hand_reason: '' }));

for (const [s, x] of Object.entries(strata)) {
  console.log(`\n${s}: ${x.rows} rows · suspect ${x.suspect} · unchecked ${x.unchecked} · consistent ${x.consistent}`);
  console.log(`  fails: ${CHECKS.map((c) => `${c} ${x.fails[c]}`).join(' · ')}`);
  console.log(`  unknown: ${CHECKS.map((c) => `${c} ${x.unknowns[c]}`).join(' · ')}`);
}
const body = JSON.stringify({ seed: SEED, per_stratum: PER, at: new Date().toISOString(), counts, strata, sample, rows: perRow }, null, 1) + '\n';
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, body);
let git: string | null = null;
try { git = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { git = null; }
writeFileSync(`${OUT}.meta.json`, JSON.stringify({ script: 'scripts/incumbent-eval/check-stored-followons.mts', git_sha: git, rows: links.length, parents_found: parents.size, sample: sample.length, output: OUT, output_sha256: createHash('sha256').update(body).digest('hex') }, null, 1) + '\n');
console.log(`\nwrote ${OUT} (+ .meta.json): ${links.length} rows, ${sample.length} sampled for the hand check. Post counts only; keep the file private.`);
