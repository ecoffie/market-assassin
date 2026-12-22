/**
 * Score the follow-on matcher offline on frozen inputs (no network): the labelled parents and the candidate pools that
 * were frozen from USAspending, replayed through matchFollowOn. Two variants side by side: the matcher at --baseline-ref
 * and the working tree.
 *
 *   npx tsx scripts/incumbent-eval/score-frozen-holdout.mts --labels labels-holdout.json \
 *     --parents parents-a.json --parents parents-b.json --candidates candidates-a.json --candidates candidates-b.json \
 *     [--baseline-ref 39723adf4] [--detail]
 *
 * The holdout labels live on claude/recompete-defense-eval and are read from the paths given, never copied into this
 * tree. Frozen candidate rows carry no place-of-performance state or office, so location rules cannot fire here: score
 * those on the live run (replay-followon-matcher.mts).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FollowOnCandidate, FollowOnParentRecord, matchFollowOn } from '../../src/lib/recompete/followon-match';
import { datasetBanner, hasFlag, perCaseOutputRefusal, readDatasetMeta, runTripwire } from '../../src/lib/evals/dataset-status';
import { scoreRows, type CaseResult } from './score-rows.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const argsOf = (name: string) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : a.startsWith(`--${name}=`) ? [a.slice(name.length + 3)] : []));
const argOf = (name: string) => argsOf(name)[0];
const readJson = (path: string) => JSON.parse(readFileSync(resolve(path), 'utf8'));

interface FrozenParent {
  piid: string; recipient?: string; uei?: string; parent_uei?: string; naics?: string; psc?: string; sub_agency?: string; office?: string;
  description?: string; pop_state?: string | null; start?: string; end?: string; amount?: number; base_and_all_options?: number;
}
interface FrozenCandidate {
  piid: string; recipient?: string; uei?: string; start?: string; end?: string; amount?: number; description?: string;
  sub_agency?: string; naics?: string; psc?: string;
}

const toParent = (p: FrozenParent): FollowOnParentRecord => ({
  piid: p.piid,
  incumbent_name: p.recipient ?? null,
  incumbent_uei: p.uei ?? null,
  incumbent_parent_uei: p.parent_uei ?? null,
  naics_code: p.naics ?? null,
  psc_code: p.psc ?? null,
  awarding_sub_agency: p.sub_agency ?? null,
  awarding_office: p.office ?? null,
  description: p.description ?? null,
  place_of_performance_state: p.pop_state ?? null,
  period_of_performance_current_end: p.end ?? null,
  period_of_performance_start: p.start ?? null,
  total_obligation: p.amount ?? null,
  potential_total_value: p.base_and_all_options ?? null,
});
const toCandidate = (c: FrozenCandidate): FollowOnCandidate => ({
  piid: c.piid,
  recipient_name: c.recipient ?? null,
  recipient_uei: c.uei ?? null,
  start: c.start ?? null,
  end: c.end ?? null,
  amount: c.amount ?? null,
  description: c.description ?? null,
  awarding_office: null,
  awarding_sub_agency: c.sub_agency ?? null,
  place_state: null,
  naics_code: c.naics ?? null,
  psc_code: c.psc ?? null,
});

const labelsFile = argOf('labels');
if (!labelsFile) { console.error('--labels <file> is required'); process.exit(2); }
const labelsJson = readJson(labelsFile);
// Harness rule 2, enforced against the file this run actually loads: a blind set never prints per-case output.
const datasetMeta = readDatasetMeta(labelsJson, labelsFile);
const perCaseRefusal = perCaseOutputRefusal(datasetMeta, labelsFile, argv);
if (perCaseRefusal) { console.error(perCaseRefusal); process.exit(2); }
const labels: Record<string, { outcome: string; followon: string | null }> = labelsJson.labels;
const parents = new Map<string, FrozenParent>();
for (const f of argsOf('parents')) for (const p of readJson(f).parents) parents.set(p.piid, p);
const pools = new Map<string, FrozenCandidate[]>();
for (const f of argsOf('candidates')) {
  for (const [id, rows] of Object.entries(readJson(f))) if (id !== 'meta') pools.set(id.split('_')[2], rows as FrozenCandidate[]);
}

const baselineRef = argOf('baseline-ref') ?? '39723adf4';
const oldFile = resolve(HERE, 'out', `followon-match.${baselineRef}.ts`);
mkdirSync(dirname(oldFile), { recursive: true });
// The copy lives in out/, so its relative imports are pointed back at src/lib/recompete (same as the replay script).
const recompeteDir = resolve(HERE, '../../src/lib/recompete');
writeFileSync(oldFile, execFileSync('git', ['show', `${baselineRef}:src/lib/recompete/followon-match.ts`], { encoding: 'utf8', cwd: resolve(HERE, '../..') })
  .replace(/(from\s+['"])\.\/([^'"]+)(['"])/g, (_m, a, rel, b) => `${a}${recompeteDir}/${rel}${b}`));
const variants: Array<[string, typeof matchFollowOn]> = [
  [`baseline (${baselineRef})`, (await import(pathToFileURL(oldFile).href)).matchFollowOn],
  ['working tree', (await import('../../src/lib/recompete/followon-match')).matchFollowOn],
];

const scorable = Object.keys(labels).filter((k) => labels[k].outcome === 'KEPT' || labels[k].outcome === 'LOST').sort();
const results: Record<string, CaseResult[]> = {};
for (const [name, matcher] of variants) {
  results[name] = scorable.map((piid) => {
    const parent = parents.get(piid);
    if (!parent) throw new Error(`label ${piid} has no frozen parent`);
    const m = matcher(toParent(parent), (pools.get(piid) ?? []).map(toCandidate));
    return {
      piid, label: labels[piid].outcome as 'KEPT' | 'LOST', outcome: m.outcome, found: m.award?.piid ?? null,
      exact_piid: !!m.award && m.award.piid === labels[piid].followon, winner_ok: false, sim: m.similarity, reasons: m.reasons,
    };
  });
}

const cols = ['cases', 'kept_right', 'lost_right', 'false_kept', 'false_lost', 'unknown'] as const;
console.log(['variant'.padEnd(24), ...cols.map((c) => c.padStart(11)), 'correct'.padStart(8)].join(' '));
for (const [name, rows] of Object.entries(results)) {
  const s = scoreRows(rows);
  console.log([name.padEnd(24), ...cols.map((c) => String(s[c]).padStart(11)), String(s.kept_right + s.lost_right).padStart(8)].join(' '));
}
for (const piid of argsOf('piid')) {
  for (const [name, rows] of Object.entries(results)) {
    const r = rows.find((x) => x.piid === piid);
    console.log(`${piid} ${name}: label=${r?.label} -> ${r?.outcome} ${r?.found ?? '-'} | ${r?.reasons.join(' | ')}`);
  }
}
if (hasFlag(argv, '--detail')) {
  const [a, b] = Object.values(results);
  a.forEach((x, i) => {
    const y = b[i];
    if (x.outcome !== y.outcome || x.found !== y.found) console.log(`${x.piid} [${x.label}] baseline=${x.outcome}:${x.found ?? '-'} new=${y.outcome}:${y.found ?? '-'} label=${labels[x.piid].followon ?? '-'}`);
  });
}
const banner = datasetBanner(datasetMeta, labelsFile);
if (banner) console.log(`\n${banner}`);
// Harness rule 7: frozen inputs make no network calls, so only an empty scored set is a set-up failure here.
for (const [name, rows] of Object.entries(results)) {
  const trip = runTripwire({ total: rows.length, undecided: 0, allowHighUnknown: hasFlag(argv, '--allow-high-unknown') });
  if (trip) { console.error(`TRIPWIRE ${name}: ${trip}`); process.exitCode = 1; }
}
