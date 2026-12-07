/**
 * Read-only replay of the follow-on matcher over Mindy's stored follow-on cohort (contract IDs only).
 * Public USAspending API only. Writes nothing except files under --out. No database, no secrets.
 *
 *   npx tsx docs/benchmarks/runs/2026-12-07/followon-cohort-816/run-cohort.mts \
 *     --cohort <csv with predecessor_piid,stored_followon_piid,captured_at_utc> --out <dir> [--baseline-ref 08a20d7be] [--first 816]
 *
 * Variants: `new` = followon-match.ts in the working tree, `old` = the same file at --baseline-ref. Both run through the same
 * findFollowOnAnyWinner (same candidate pool, same three-page guard, same parent-UEI check) on one cached set of responses.
 * Parent records come from USAspending by PIID (current end date, office, parent UEI), not from the production table.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findFollowOnAnyWinner } from '../../../../../src/lib/recompete/find-followon-any';
import type { FollowOnParentRecord } from '../../../../../src/lib/recompete/followon-match';

const argv = process.argv.slice(2);
const argOf = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const API = 'https://api.usaspending.gov/api/v2';
const normPiid = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const out = resolve(argOf('out') ?? '.');
const cachePath = resolve(argOf('cache') ?? `${out}/cohort-cache.json`);
const baselineRef = argOf('baseline-ref') ?? '08a20d7be';
const repo = resolve(import.meta.dirname, '../../../../..');

const rows = readFileSync(resolve(argOf('cohort')!), 'utf8').trim().split('\n').slice(1).map((l) => {
  const [predecessor_piid, stored_followon_piid, , captured_at_utc] = l.split(',');
  return { predecessor_piid, stored_followon_piid, captured_at_utc };
}).slice(0, argOf('first') ? Number(argOf('first')) : undefined);

mkdirSync(out, { recursive: true });
const cache: Record<string, { status: number; body: string }> = {};
for (const f of [cachePath, resolve(repo, 'scripts/incumbent-eval/out/replay-cache.json')]) if (existsSync(f)) Object.assign(cache, JSON.parse(readFileSync(f, 'utf8')));
let misses = 0;
const memo: typeof fetch = async (url, init) => {
  const key = String(url) + '|' + (init?.body ?? '');
  if (!cache[key]) {
    for (let attempt = 0; ; attempt++) {
      let r: Response | null = null;
      try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }); } catch (err) { if (attempt >= 4) throw err; }
      if (r && (r.ok || attempt >= 4 || (r.status < 500 && r.status !== 429))) { cache[key] = { status: r.status, body: await r.text() }; misses++; break; }
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt));
    }
  }
  return new Response(cache[key].body, { status: cache[key].status });
};
const post = async (path: string, body: unknown) => (await memo(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;

async function loadParent(piid: string): Promise<{ parent: FollowOnParentRecord; matches: number } | null> {
  const found = await post('/search/spending_by_award/', {
    filters: { award_ids: [piid], award_type_codes: ['A', 'B', 'C', 'D'] },
    fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Sub Agency', 'NAICS', 'PSC', 'Start Date', 'End Date', 'Description', 'generated_internal_id'],
    limit: 10,
  });
  const hits = (found.results ?? []).filter((r: any) => normPiid(r['Award ID']) === normPiid(piid));
  const row = hits[0];
  if (!row) return null;
  const r = await memo(`${API}/awards/${encodeURIComponent(row.generated_internal_id)}/`);
  const a = r.ok ? ((await r.json()) as any) : null;
  return { matches: hits.length, parent: {
    piid, incumbent_name: row['Recipient Name'] ?? null, incumbent_uei: row['Recipient UEI'] ?? null,
    incumbent_parent_uei: a?.recipient?.parent_recipient_uei ?? null, naics_code: row.NAICS?.code ?? null, psc_code: row.PSC?.code ?? null,
    awarding_sub_agency: row['Awarding Sub Agency'] ?? null, awarding_office: a?.awarding_agency?.office_agency_name ?? null,
    description: row.Description ?? null, place_of_performance_state: a?.place_of_performance?.state_code ?? null,
    period_of_performance_current_end: row['End Date'] ?? null,
  } };
}

type Res = { outcome: 'kept' | 'lost' | 'unknown' | 'incomplete' | 'failed'; found: string | null; family: string | null; sim: number | null };
const oldFile = resolve(out, `followon-match.${baselineRef}.ts`);
writeFileSync(oldFile, execFileSync('git', ['show', `${baselineRef}:src/lib/recompete/followon-match.ts`], { encoding: 'utf8', cwd: repo }));
const oldMatcher = (await import(pathToFileURL(oldFile).href)).matchFollowOn;

async function run(parent: FollowOnParentRecord, matcher?: typeof oldMatcher): Promise<Res> {
  try {
    const r = await findFollowOnAnyWinner(parent, { fetchImpl: memo, matcher, signal: AbortSignal.timeout(180_000) });
    if (r.status === 'ok') return { outcome: r.outcome, found: r.award?.piid ?? null, family: r.family, sim: r.similarity };
    return { outcome: /incomplete candidate pool/.test(r.error) ? 'incomplete' : 'failed', found: null, family: null, sim: null };
  } catch { return { outcome: 'failed', found: null, family: null, sim: null }; }
}

const startedAt = new Date().toISOString();
const results: any[] = new Array(rows.length);
let next = 0, done = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < rows.length) {
    const i = next++;
    const c = rows[i];
    let p: Awaited<ReturnType<typeof loadParent>> = null;
    try { p = await loadParent(c.predecessor_piid); } catch { /* unresolved below */ }
    results[i] = p
      ? { ...c, parent_found: true, parent_matches: p.matches, parent_end: p.parent.period_of_performance_current_end, new: await run(p.parent), old: await run(p.parent, oldMatcher) }
      : { ...c, parent_found: false, parent_matches: 0, parent_end: null, new: { outcome: 'failed', found: null, family: null, sim: null }, old: { outcome: 'failed', found: null, family: null, sim: null } };
    if (++done % 50 === 0) { process.stdout.write(`${done}/${rows.length} (live requests ${misses})\n`); writeFileSync(cachePath, JSON.stringify(cache)); }
  }
}));
writeFileSync(cachePath, JSON.stringify(cache));
writeFileSync(resolve(out, 'raw-results.json'), JSON.stringify({ started_at: startedAt, finished_at: new Date().toISOString(), baseline_ref: baselineRef, results }));
console.log(`done ${rows.length}, live requests ${misses}`);
