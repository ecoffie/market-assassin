/**
 * T6 recompete timing, proper test: does the end date AS IT STOOD before the follow-on predict the follow-on start?
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/incumbent-eval/timing-history.mts [--fetch]
 *
 * --bq <csv> scores from the BigQuery `awards` export instead (columns award_id, piid, mod_number, action_date,
 * pop_end_date[, in_list]; rows with in_list=false are ignored) and prints, for contracts that also have a
 * USAspending file, how many as-of end dates agree.
 *
 * --fetch downloads each parent's public USAspending award file (POST api.usaspending.gov/api/v2/download/contract/,
 * zip served from files.usaspending.gov) and keeps, per modification, action date + current/potential end date in
 * out/mods/<piid>.json. Free, no model. Without --fetch it only scores the cached files.
 *
 * For a lead time L (90/180/365 days): as-of = follow-on start − L. Known end = the end date on the last
 * modification signed on or before as-of. Gap = follow-on start − known end. Contracts with no modification
 * on or before as-of are reported as not measurable, never as zero.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OUT_DIR, ROOT } from './common.mjs';

const MODS = join(OUT_DIR, 'mods');
mkdirSync(MODS, { recursive: true });
const labels: Record<string, { outcome: string; followon?: string }> = JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')).labels;
const parents = new Map<string, any>();
for (const f of [join(OUT_DIR, 'pilot', 'parents.json'), join(OUT_DIR, 'parents.json')]) {
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) parents.set(p.piid, p);
}
const CANDS = join(OUT_DIR, 'candidates.json');
const cands: Record<string, Array<{ piid: string; start?: string }>> = existsSync(CANDS) ? JSON.parse(readFileSync(CANDS, 'utf8')) : {};
const day = (s?: string | null) => (s ? Date.parse(s.slice(0, 10)) / 86_400_000 : null);

type Case = { piid: string; id: string; outcome: string; start: number; end: number | null };
const cases: Case[] = [];
// --cohort <csv>: score a list of verified links instead of the T4 hand labels (B3 at scale, #3148). Columns:
// predecessor_award_id, predecessor_piid, followon_start, outcome (KEPT/LOST; anything else counts as UNKNOWN).
// Rows without a follow-on start are skipped and counted, never scored as zero.
const COHORT = process.argv.includes('--cohort') ? process.argv[process.argv.indexOf('--cohort') + 1] : null;
for (const [piid, l] of COHORT ? [] : Object.entries(labels)) {
  if ((l.outcome !== 'KEPT' && l.outcome !== 'LOST') || !l.followon) continue;
  const p = parents.get(piid);
  const f = p && (cands[p.id] ?? []).find((c) => c.piid === l.followon);
  const start = day(f?.start);
  if (start != null) cases.push({ piid, id: p.id, outcome: l.outcome, start, end: day(p.end) });
}
let cohortSkipped = 0;
if (COHORT) {
  const [head, ...rows] = parseCsv(readFileSync(COHORT, 'utf8'));
  const i = (n: string) => head.indexOf(n);
  const [iAw, iPiid, iStart, iOut] = [i('predecessor_award_id'), i('predecessor_piid'), i('followon_start'), i('outcome')];
  if ([iAw, iPiid, iStart].some((x) => x < 0)) throw new Error('cohort csv missing columns (predecessor_award_id, predecessor_piid, followon_start)');
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.length <= iStart || !r[iAw]) continue;
    const start = day(r[iStart]);
    if (start == null || seen.has(r[iAw])) { cohortSkipped++; continue; }
    seen.add(r[iAw]);
    const o = iOut >= 0 ? (r[iOut] || '').toUpperCase() : '';
    cases.push({ piid: r[iPiid], id: r[iAw], outcome: o === 'KEPT' || o === 'LOST' ? o : 'UNKNOWN', start, end: null });
  }
}

// Minimal CSV line parser (quoted fields, doubled quotes).
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

const PENDING = join(MODS, '_pending.json');
function saveMods(c: Case, zip: Buffer): void {
  const dir = mkdtempSync(join(tmpdir(), 'mods-'));
  try {
    writeFileSync(join(dir, 'a.zip'), zip);
    execFileSync('unzip', ['-q', '-o', join(dir, 'a.zip'), '-d', dir]);
    const csv = readdirSync(dir).find((f) => /(TransactionHistory|PrimeTransactions)/i.test(f) && f.endsWith('.csv'));
    if (!csv) throw new Error('no transactions csv');
    const [head, ...rows] = parseCsv(readFileSync(join(dir, csv), 'utf8'));
    const col = (n: string) => head.indexOf(n);
    const [iMod, iAct, iCur, iPot] = ['modification_number', 'action_date', 'period_of_performance_current_end_date', 'period_of_performance_potential_end_date'].map(col);
    if ([iMod, iAct, iCur].some((i) => i < 0)) throw new Error('missing columns');
    const mods = rows.filter((r) => r.length > iCur).map((r) => ({ mod: r[iMod], action_date: r[iAct] || null, current_end: r[iCur] || null, potential_end: iPot >= 0 ? r[iPot] || null : null }));
    writeFileSync(join(MODS, `${c.piid}.json`), JSON.stringify({ piid: c.piid, award_id: c.id, fetched_at: new Date().toISOString(), mods }, null, 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// USAspending builds each award file in a queue (one took 28 minutes), so submit every request first, then collect.
if (process.argv.includes('--fetch')) {
  const pending: Record<string, string> = existsSync(PENDING) ? JSON.parse(readFileSync(PENDING, 'utf8')) : {};
  for (const c of cases) {
    if (existsSync(join(MODS, `${c.piid}.json`)) || pending[c.piid]) continue;
    const r = await fetch('https://api.usaspending.gov/api/v2/download/contract/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ award_id: c.id, file_format: 'csv' }) });
    if (r.ok) pending[c.piid] = ((await r.json()) as { file_name: string }).file_name; else console.error(`${c.piid}: request HTTP ${r.status}`);
    writeFileSync(PENDING, JSON.stringify(pending, null, 1));
  }
  console.log(`submitted; ${Object.keys(pending).length} pending`);
  const deadline = Date.now() + 100 * 60_000;
  while (Object.keys(pending).length && Date.now() < deadline) {
    for (const [piid, name] of Object.entries(pending)) {
      // The status endpoint sometimes answers with an error page; treat that as 'not ready' and retry next pass.
      const s = (await fetch(`https://api.usaspending.gov/api/v2/download/status?file_name=${name}`).then((r) => r.json()).catch(() => ({ status: 'unknown' }))) as { status: string };
      if (s.status === 'failed') { console.error(`${piid}: build failed`); delete pending[piid]; continue; }
      if (s.status !== 'finished') continue;
      const z = await fetch(`https://files.usaspending.gov/generated_downloads/${name}`);
      const buf = Buffer.from(await z.arrayBuffer());
      if (!z.ok || buf.subarray(0, 2).toString() !== 'PK') continue; // not served yet; retry next pass
      try { saveMods(cases.find((c) => c.piid === piid)!, buf); process.stdout.write('.'); } catch (e) { console.error(`${piid}: ${(e as Error).message}`); }
      delete pending[piid];
      writeFileSync(PENDING, JSON.stringify(pending, null, 1));
    }
    if (Object.keys(pending).length) await new Promise((ok) => setTimeout(ok, 30_000));
  }
  console.log(`\n${readdirSync(MODS).filter((f) => !f.startsWith('_')).length} files cached, ${Object.keys(pending).length} still pending (rerun --fetch to collect)`);
}

type Mod = { action_date: string | null; current_end: string | null };
const BQ = process.argv.includes('--bq') ? process.argv[process.argv.indexOf('--bq') + 1] : null;
const bqMods = new Map<string, Mod[]>();
if (BQ) {
  const [head, ...rows] = parseCsv(readFileSync(BQ, 'utf8'));
  const i = (n: string) => head.indexOf(n);
  const [iAw, iAct, iEnd, iIn] = [i('award_id'), i('action_date'), i('pop_end_date'), i('in_list')];
  if ([iAw, iAct, iEnd].some((x) => x < 0)) throw new Error('bq csv missing columns');
  for (const r of rows) {
    if (r.length <= iEnd || (iIn >= 0 && r[iIn] !== 'true')) continue;
    const list = bqMods.get(r[iAw]) ?? []; list.push({ action_date: r[iAct] || null, current_end: r[iEnd] || null }); bqMods.set(r[iAw], list);
  }
}
const fileMods = (c: Case): Mod[] | null => { const f = join(MODS, `${c.piid}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).mods : null; };
const modsFor = (c: Case): Mod[] | null => (BQ ? bqMods.get(c.id) ?? null : fileMods(c));
const knownEnd = (mods: Mod[], asOf: number): number | null | undefined => {
  const known = mods.filter((m) => m.action_date && day(m.action_date)! <= asOf).sort((a, b) => day(a.action_date)! - day(b.action_date)!);
  if (!known.length) return undefined;
  return day([...known].reverse().find((m) => m.current_end)?.current_end);
};

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '—');
console.log(`${cases.length} contracts with a confirmed follow-on start${COHORT ? ` (cohort ${COHORT}; ${cohortSkipped} rows skipped: no follow-on start or a repeated predecessor)` : ''}`);
const summary: any[] = [];
for (const lead of [0, 90, 180, 365]) {
  const gaps: Array<{ g: number; outcome: string }> = []; let noMod = 0, noFile = 0, noEnd = 0;
  for (const c of cases) {
    const mods = modsFor(c);
    if (!mods) { noFile++; continue; }
    const end = knownEnd(mods, c.start - lead);
    if (end === undefined) { noMod++; continue; }
    if (end == null) { noEnd++; continue; }
    gaps.push({ g: c.start - end, outcome: c.outcome });
  }
  const g = gaps.map((x) => x.g), a = g.map(Math.abs);
  const row = {
    lead_days: lead, measured: g.length, no_file: noFile, no_mod_by_then: noMod, no_end_date: noEnd,
    median_gap: g.length ? median(g) : null, within_30: pct(a.filter((x) => x <= 30).length, g.length), within_90: pct(a.filter((x) => x <= 90).length, g.length),
    later_than_90: pct(g.filter((x) => x > 90).length, g.length), earlier_than_90: pct(g.filter((x) => x < -90).length, g.length),
    kept_median: gaps.some((x) => x.outcome === 'KEPT') ? median(gaps.filter((x) => x.outcome === 'KEPT').map((x) => x.g)) : null,
    lost_median: gaps.some((x) => x.outcome === 'LOST') ? median(gaps.filter((x) => x.outcome === 'LOST').map((x) => x.g)) : null,
  };
  summary.push(row);
  console.log(JSON.stringify(row));
}
if (BQ) {
  let both = 0, agree = 0, differ: string[] = [];
  for (const c of cases) {
    const a = fileMods(c), b = bqMods.get(c.id);
    if (!a || !b) continue;
    for (const lead of [0, 90, 180, 365]) {
      const x = knownEnd(a, c.start - lead), y = knownEnd(b, c.start - lead);
      both++; if (x === y) agree++; else differ.push(`${c.piid}@${lead}d file=${x} bq=${y}`);
    }
  }
  console.log(`BigQuery vs USAspending files: ${agree}/${both} as-of end dates agree`); differ.slice(0, 15).forEach((d) => console.log('  ' + d));
  console.log(`awards in BQ export: ${cases.filter((c) => bqMods.has(c.id)).length}/${cases.length}`);
}
writeFileSync(join(OUT_DIR, COHORT ? 'timing-history-cohort.json' : BQ ? 'timing-history-bq.json' : 'timing-history.json'), JSON.stringify({ cases: cases.length, cohort: COHORT, cohort_skipped: COHORT ? cohortSkipped : undefined, source: BQ ? 'bigquery' : 'usaspending files', summary }, null, 1));
