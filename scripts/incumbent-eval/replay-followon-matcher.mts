/**
 * Replay the any-winner follow-on matcher, old vs new, on the 109 hand-labelled recompete cases (72 KEPT, 37 LOST).
 * Public USAspending API only; no Mindy data, no writes. Responses are cached in out/ (git-ignored) so every variant
 * scores the same candidate pools.
 *
 *   npx tsx scripts/incumbent-eval/replay-followon-matcher.mts [--baseline-ref 08a20d7be] [--labels followon-labels-postcutoff-22.json] [--matcher label=path.ts ...] [--search-budget N] [--detail] [--replay-only] [--allow-high-unknown] [--require-win] [--write-results path.json] [--replay-out out/replay-<set>.json]
 *
 * Variants: `old` = followon-match.ts at --baseline-ref (default: the commit PR #3152 branched from), `new` = the working
 * tree. Both run through the same findFollowOnAnyWinner (same pool query, same request budget, same parent-UEI check).
 *
 * Metrics (labels: KEPT = the work went to the incumbent's family, LOST = it went elsewhere):
 *   kept right   KEPT label, call `kept`                     (more is better)
 *   false kept   LOST label, call `kept`                     (fewer is better)
 *   lost right   LOST label, call `lost`
 *   false lost   KEPT label, call `lost`
 *   unknown      the matcher abstained
 *   incomplete   the candidate search could not read its whole pool within the request budget (--search-budget 0 = the old three-page guard) (a lookup failure, identical for every variant)
 *   exact PIID   the named follow-on award is the labelled one
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findFollowOnAnyWinner } from '../../src/lib/recompete/find-followon-any';
import type { FollowOnParentRecord } from '../../src/lib/recompete/followon-match';
import { assertFrozenInputs, cacheDigest, makeReplayFetch, REPLAY_CACHE_VERSION, type ReplayCache } from '../../src/lib/evals/incumbent/replay-cache';
import { datasetBanner, hasFlag, perCaseOutputRefusal, readDatasetMeta, runTripwire, type DatasetMeta } from '../../src/lib/evals/dataset-status';
import { scoreRows, undecidedCount, type CaseResult } from './score-rows.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, 'out');
const API = 'https://api.usaspending.gov/api/v2';
// Importing this file must stay inert: argv, the label file and the cache are read only when main() runs.
let argv: string[] = [];
const argsOf = (name: string) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : a.startsWith(`--${name}=`) ? [a.slice(name.length + 3)] : []));
const argOf = (name: string) => argsOf(name)[0];
const normPiid = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

type Label = { outcome: 'KEPT' | 'LOST'; followon: string | null; winner: string | null };
let labels: Record<string, Label> = {};
let cache: ReplayCache = {};
let replayOnly = false;
// Versioned cache (Data Core harness plan rule 5): only 2xx non-empty answers are stored, keys carry the cache version,
// and --replay-only refuses to go live on a miss. The old unversioned out/replay-cache.json is never read.
const cachePath = resolve(OUT, `replay-cache.${REPLAY_CACHE_VERSION}.json`);
let replay: ReturnType<typeof makeReplayFetch>;
const memo: typeof fetch = (url, init) => replay.fetch(url, init);
const post = async (path: string, body: unknown) => (await memo(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const get = async (path: string) => { const r = await memo(`${API}${path}`); return r.ok ? ((await r.json()) as any) : null; };

interface Parent extends FollowOnParentRecord { generated_id: string; original_end?: string | null }
async function loadParent(piid: string): Promise<Parent> {
  const found = await post('/search/spending_by_award/', {
    filters: { award_ids: [piid], award_type_codes: ['A', 'B', 'C', 'D'] },
    fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Sub Agency', 'NAICS', 'PSC', 'Start Date', 'End Date', 'Description', 'generated_internal_id'],
    limit: 10,
  });
  const row = (found.results ?? []).find((r: any) => normPiid(r['Award ID']) === normPiid(piid));
  if (!row) throw new Error(`parent ${piid} not found in USAspending`);
  const a = await get(`/awards/${encodeURIComponent(row.generated_internal_id)}/`);
  return {
    generated_id: row.generated_internal_id,
    piid,
    incumbent_name: row['Recipient Name'] ?? null,
    incumbent_uei: row['Recipient UEI'] ?? null,
    incumbent_parent_uei: a?.recipient?.parent_recipient_uei ?? null,
    naics_code: row.NAICS?.code ?? null,
    psc_code: row.PSC?.code ?? null,
    awarding_sub_agency: row['Awarding Sub Agency'] ?? null,
    awarding_office: a?.awarding_agency?.office_agency_name ?? null,
    description: row.Description ?? null,
    place_of_performance_state: a?.place_of_performance?.state_code ?? null,
    period_of_performance_current_end: row['End Date'] ?? null,
    period_of_performance_start: row['Start Date'] ?? null,
    total_obligation: a?.total_obligation ?? null,
    potential_total_value: a?.base_and_all_options ?? null,
  };
}

const sameCompany = (a: string | null, b: string | null) => {
  const SUFFIX = new Set('LLC INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED LP LLP PLLC PC THE OF AND JV JOINT VENTURE GROUP'.split(' '));
  const toks = (s: string | null) => new Set((s ?? '').toUpperCase().replace(/\./g, '').replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !SUFFIX.has(w)));
  const x = toks(a), y = toks(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every((w) => big.has(w));
};

async function main(args: string[]) {
  argv = args;
  // Only KEPT and LOST rows are scored; a holdout file also carries PENDING and EXCLUDED rows.
  const labelsFile = argOf('labels') ?? 'followon-labels-109.json';
  const labelsJson = JSON.parse(readFileSync(resolve(HERE, labelsFile), 'utf8'));
  // Harness rule 2: a blind set never prints or saves per-case output; a seen or dev set says it is not a release gate.
  const datasetMeta: DatasetMeta = readDatasetMeta(labelsJson, labelsFile);
  const perCaseRefusal = perCaseOutputRefusal(datasetMeta, labelsFile, argv);
  if (perCaseRefusal) { console.error(perCaseRefusal); process.exit(2); }
  labels = Object.fromEntries(
    Object.entries<Label>(labelsJson.labels)
      .filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST'),
  );
  mkdirSync(OUT, { recursive: true });
  replayOnly = hasFlag(argv, '--replay-only');
  if (replayOnly && !existsSync(cachePath)) {
    console.error(`--replay-only: no cache at ${cachePath}. Run once without --replay-only to fill it.`);
    process.exit(1);
  }
  cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  replay = makeReplayFetch({ cache, replayOnly });
  const baselineRef = argOf('baseline-ref') ?? '08a20d7be';
  const searchBudget = argOf('search-budget') === undefined ? undefined : Number(argOf('search-budget'));
  const variants: Array<{ name: string; matcher: typeof import('../../src/lib/recompete/followon-match').matchFollowOn | undefined }> = [];
  const loadMatcher = async (file: string) => (await import(pathToFileURL(file).href)).matchFollowOn;
  const oldFile = resolve(OUT, `followon-match.${baselineRef}.ts`);
  // The copy lives in out/, so its relative imports (./place-terms, ...) are pointed back at src/lib/recompete. Exact when
  // those siblings are unchanged since the baseline ref (always true for --baseline-ref HEAD).
  const recompeteDir = resolve(HERE, '../../src/lib/recompete');
  const oldSource = execFileSync('git', ['show', `${baselineRef}:src/lib/recompete/followon-match.ts`], { encoding: 'utf8', cwd: resolve(HERE, '../..') })
    .replace(/(from\s+['"])\.\/([^'"]+)(['"])/g, (_m, a, rel, b) => `${a}${recompeteDir}/${rel}${b}`);
  writeFileSync(oldFile, oldSource);
  variants.push({ name: `old (${baselineRef})`, matcher: await loadMatcher(oldFile) });
  variants.push({ name: 'new (working tree)', matcher: undefined });
  for (const spec of argsOf('matcher')) { const [name, path] = spec.split('='); variants.push({ name, matcher: await loadMatcher(resolve(path)) }); }

  const piids = Object.keys(labels).sort();
  const parents = new Map<string, Parent>();
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < piids.length) { const p = piids[next++]; parents.set(p, await loadParent(p)); } }));

  const results: Record<string, CaseResult[]> = {};
  for (const v of variants) {
    const rows: CaseResult[] = [];
    let i = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (i < piids.length) {
        const piid = piids[i++];
        const l = labels[piid];
        const parent = parents.get(piid)!;
        const r = await findFollowOnAnyWinner(parent, { fetchImpl: memo, matcher: v.matcher, maxSearchRequests: searchBudget, signal: AbortSignal.timeout(120_000) });
        // findFollowOnAnyWinner turns a thrown miss into a 'failed' or 'unknown' row; stop before it is scored.
        assertFrozenInputs(replay.stats, replay.missed);
        const incomplete = r.status === 'failed' && /incomplete candidate pool/.test(r.error);
        const outcome = r.status === 'ok' ? r.outcome : incomplete ? 'incomplete' : 'failed';
        const award = r.status === 'ok' ? r.award : null;
        rows.push({
          piid, label: l.outcome, outcome, found: award?.piid ?? null,
          exact_piid: !!award && !!l.followon && normPiid(award.piid) === normPiid(l.followon),
          winner_ok: !!award && (l.outcome === 'KEPT' ? r.status === 'ok' && r.outcome === 'kept' : sameCompany(award.recipient_name, l.winner)),
          sim: r.status === 'ok' ? r.similarity : null,
          reasons: r.status === 'ok' ? r.reasons : [r.error],
        });
      }
    }));
    rows.sort((a, b) => a.piid.localeCompare(b.piid));
    results[v.name] = rows;
  }
  assertFrozenInputs(replay.stats, replay.missed);
  if (!replayOnly) writeFileSync(cachePath, JSON.stringify(cache));
  // Two runs on the same inputs must print the same digest (rule 5). Live calls or uncached answers mean the run was not frozen.
  console.log(`cache ${REPLAY_CACHE_VERSION}: digest ${cacheDigest(cache).slice(0, 16)} · ${replay.stats.hits} hits · ${replay.stats.live} live calls · ${replay.stats.uncached} uncached answers${replayOnly ? ' · replay-only' : ''}`);
  // --replay-out keeps one full replay (parents + every variant's rows) per label set; run-followon-web-fallback.mts reads it.
  // It is per-case output, so a blind set never writes it (the default path included); --replay-out is refused there.
  if (datasetMeta.status !== 'blind') {
    writeFileSync(resolve(argOf('replay-out') ?? resolve(OUT, 'replay-followon.json')), JSON.stringify({ labels: labelsFile, parents: Object.fromEntries(parents), results }, null, 1));
  }

  const cols = ['cases', 'kept_right', 'false_kept', 'lost_right', 'false_lost', 'unknown', 'incomplete', 'failed', 'exact_piid'] as const;
  console.log(['variant'.padEnd(22), ...cols.map((c) => c.padStart(11))].join(' '));
  const summary: Record<string, ReturnType<typeof scoreRows>> = {};
  for (const [name, rows] of Object.entries(results)) {
    summary[name] = scoreRows(rows);
    console.log([name.padEnd(22), ...cols.map((c) => String(summary[name][c]).padStart(11))].join(' '));
  }
  const banner = datasetBanner(datasetMeta, labelsFile);
  if (banner) console.log(`\n${banner}`);
  // Harness rule 7: a run where most cases are undecidable is a set-up failure (e.g. a broken fetch), not a result.
  for (const [vname, rows] of Object.entries(results)) {
    const trip = runTripwire({ total: rows.length, undecided: undecidedCount(rows), allowHighUnknown: hasFlag(argv, '--allow-high-unknown') });
    if (trip) { console.error(`TRIPWIRE ${vname}: ${trip}`); process.exitCode = 1; }
  }
  const names = Object.keys(results);
  const [oldName, newName] = [names[0], names[1]];
  const o = summary[oldName], nw = summary[newName];
  const beatsKept = nw.kept_right > o.kept_right, beatsFalse = nw.false_kept < o.false_kept;
  console.log(`\nnew vs old: kept right ${o.kept_right} -> ${nw.kept_right} (${beatsKept ? 'BETTER' : 'NOT better'}), false kept ${o.false_kept} -> ${nw.false_kept} (${beatsFalse ? 'BETTER' : 'NOT better'})`);
  if (hasFlag(argv, '--detail')) {
    const byPiid = (rows: CaseResult[]) => new Map(rows.map((r) => [r.piid, r]));
    const a = byPiid(results[oldName]), b = byPiid(results[newName]);
    for (const piid of piids) {
      const x = a.get(piid)!, y = b.get(piid)!;
      if (x.outcome !== y.outcome || x.found !== y.found) console.log(`${piid} [${x.label}] old=${x.outcome}:${x.found ?? '-'} new=${y.outcome}:${y.found ?? '-'} label=${labels[piid].followon ?? '-'} end=${parents.get(piid)!.period_of_performance_current_end}`);
    }
  }
  const resultsPath = argOf('write-results');
  if (resultsPath) {
    const byOld = new Map(results[oldName].map((r) => [r.piid, r]));
    // exact_piid: the named follow-on is the labelled one; winner_ok: the named winner is the labelled winner (losses).
    const compact = (r: CaseResult) => ({ outcome: r.outcome, found: r.found, exact_piid: r.exact_piid, winner_ok: r.winner_ok });
    mkdirSync(dirname(resolve(resultsPath)), { recursive: true });
    writeFileSync(resolve(resultsPath), JSON.stringify({
      meta: { baseline_ref: baselineRef, labels: labelsFile, source: 'public USAspending API v2, replayed through findFollowOnAnyWinner (same pool, same three-page guard)' },
      summary: summary,
      cases: results[newName].map((r) => ({ piid: r.piid, label: r.label, labelled_followon: labels[r.piid].followon, parent_end: parents.get(r.piid)!.period_of_performance_current_end, old: compact(byOld.get(r.piid)!), new: compact(r) })),
    }, null, 1) + '\n');
  }
  // Never lower an exit code the tripwire already raised.
  if (!(beatsKept && beatsFalse) && hasFlag(argv, '--require-win')) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main(process.argv.slice(2));
