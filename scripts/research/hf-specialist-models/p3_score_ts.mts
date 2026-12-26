/**
 * P3 Arm 1 (record-checks.ts on main) and Arm 2 (pair-counts.csv rare-pair rule) scorer.
 * Pure & offline. Reads label files without modifying them.
 *
 * Usage:
 *   # Dev tuning (Arm 1 + Arm 2 grid search on t3 + fresh):
 *   npx tsx scripts/research/hf-specialist-models/p3_score_ts.mts --split dev --pairs ~/benchmark-runs/p3-awards-fy18-25/pair-counts.csv --out /tmp/p3-dev-arm12.json
 *
 *   # Blind scoring (ONLY after p3-plan.md is frozen & pushed):
 *   npx tsx scripts/research/hf-specialist-models/p3_score_ts.mts --split blind --pairs ~/benchmark-runs/p3-awards-fy18-25/pair-counts.csv --share 0.02 --max-seen 25 --out /tmp/p3-blind-arm12.json
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { checkAwardRecord, type RecordCheckInput } from '../../../src/lib/usaspending/record-checks';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const EVAL_DIR = join(REPO_ROOT, 'scripts/record-errors-eval');

const args = process.argv.slice(2);
const arg = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const split = arg('split') ?? 'dev';
const pairsPath = arg('pairs');
const outPath = arg('out');
const frozenShare = arg('share') ? Number(arg('share')) : null;
const frozenMaxSeen = arg('max-seen') ? Number(arg('max-seen')) : null;

if (!pairsPath || !existsSync(pairsPath)) {
  console.error(`Missing --pairs file: ${pairsPath}`);
  process.exit(2);
}

const toInput = (r: Record<string, any>): RecordCheckInput => ({
  description: r.description,
  naicsCode: r.naics,
  naicsDescription: r.naics_description,
  pscCode: r.psc,
  pscDescription: r.psc_description,
  recipientName: r.recipient,
  recipientCity: r.recipient_city ?? null,
  recipientState: r.recipient_state,
  popCity: r.pop_city,
  popState: r.pop_state,
  awardingOffice: r.office,
  offersReceived: r.number_of_offers,
});

const FILES: Record<string, string> = {
  t3: 'labels.json',
  fresh: 'fresh-labels.json',
  'fresh-v3': 'fresh-v3-labels.json',
  'fresh-v4': 'fresh-v4-labels.json',
  heldout: 'heldout-labels.json',
};

type Case = {
  id: string;
  record: Record<string, any>;
  errors: Array<{ field: string; wrong_field?: string | null; why?: string }>;
  excluded?: string | null;
  status?: string | null;
};

function readLabelFile(setName: string): { raw: string; source: string; sha256: string; cases: Case[] } {
  const rel = `scripts/record-errors-eval/${FILES[setName]}`;
  const full = join(REPO_ROOT, rel);
  let raw: string;
  let source: string;
  if (existsSync(full)) {
    raw = readFileSync(full, 'utf8');
    source = rel;
  } else {
    raw = execFileSync('git', ['show', `origin/main:${rel}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    source = `origin/main:${rel}`;
  }
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const parsed = JSON.parse(raw);
  const cases = (parsed.cases as Case[]).filter((c) => !c.excluded && c.status !== 'excluded');
  return { raw, source, sha256, cases };
}

const isCodeErr = (c: Case) => c.errors.some((e) => e.field === 'codes' || e.field === 'naics' || e.field === 'psc');
const isClean = (c: Case) => !c.errors.length;
const isCodeIssue = (i: { field: string }) => i.field === 'codes' || i.field === 'naics' || i.field === 'psc';

// Load pair counts (same logic as scripts/record-errors-eval/cooccur/score-rare-pairs.mts)
const pair = new Map<string, number>();
const pscTotal = new Map<string, number>();
const pairLines = readFileSync(pairsPath, 'utf8').trim().split('\n').slice(1);
for (const line of pairLines) {
  const [naics, psc, n] = line.split(',');
  const k = `${naics}|${psc}`;
  const c = Number(n);
  pair.set(k, c);
  pscTotal.set(psc, (pscTotal.get(psc) ?? 0) + c);
}

function rarePairFlag(r: Record<string, any>, share: number, maxSeen: number): { flagged: boolean | null; seen: number; total: number; ratio: number | null } {
  const psc = String(r.psc ?? '').toUpperCase().trim();
  const naics = String(r.naics ?? '').trim();
  const tot = pscTotal.get(psc) ?? 0;
  if (!psc || !naics || !tot) return { flagged: null, seen: 0, total: tot, ratio: null };
  const n = pair.get(`${naics}|${psc}`) ?? 0;
  const ratio = n / tot;
  return { flagged: n <= maxSeen && ratio < share, seen: n, total: tot, ratio };
}

const targetSets = split === 'dev' ? ['t3', 'fresh'] : split === 'blind' ? ['fresh-v3', 'fresh-v4', 'heldout'] : [];
if (!targetSets.length) {
  console.error(`Unknown --split ${split}`);
  process.exit(2);
}

const loaded = Object.fromEntries(targetSets.map((s) => [s, readLabelFile(s)]));
const allCases = targetSets.flatMap((s) => loaded[s].cases.map((c) => ({ set: s, c })));

// Benchmark CPU inference latency (100 passes over all cases for stable sub-ms measurement)
const N_BENCH = 100;
const inputs = allCases.map(({ c }) => toInput(c.record));
const t1Start = performance.now();
for (let iter = 0; iter < N_BENCH; iter++) {
  for (const inp of inputs) checkAwardRecord(inp);
}
const arm1MsPerRecord = (performance.now() - t1Start) / (N_BENCH * inputs.length);

const benchShare = frozenShare ?? 0.02;
const benchMaxSeen = frozenMaxSeen ?? 25;
const t2Start = performance.now();
for (let iter = 0; iter < N_BENCH; iter++) {
  for (const { c } of allCases) rarePairFlag(c.record, benchShare, benchMaxSeen);
}
const arm2MsPerRecord = (performance.now() - t2Start) / (N_BENCH * allCases.length);

function summarizeArm1(filterCodeOnly: boolean) {
  const perSet: Record<string, any> = {};
  let poolCaught = 0, poolCodeErrs = 0, poolFA = 0, poolClean = 0, poolNonCodeFlagged = 0, poolNonCodeTotal = 0;
  const rows: any[] = [];
  for (const s of targetSets) {
    let caught = 0, codeErrs = 0, fa = 0, clean = 0, nonCodeFlagged = 0, nonCodeTotal = 0;
    for (const c of loaded[s].cases) {
      const chk = checkAwardRecord(toInput(c.record));
      const issues = filterCodeOnly ? chk.issues.filter(isCodeIssue) : chk.issues;
      const flagged = issues.length > 0;
      const codeErr = isCodeErr(c);
      const cl = isClean(c);
      if (codeErr) { codeErrs++; if (flagged) caught++; }
      else if (cl) { clean++; if (flagged) fa++; }
      else { nonCodeTotal++; if (flagged) nonCodeFlagged++; }
      rows.push({
        set: s,
        id: c.id,
        label_kind: codeErr ? 'code_error' : cl ? 'clean' : 'non_code_error',
        flagged,
        rules: issues.map((i) => i.rule),
      });
    }
    poolCaught += caught; poolCodeErrs += codeErrs; poolFA += fa; poolClean += clean;
    poolNonCodeFlagged += nonCodeFlagged; poolNonCodeTotal += nonCodeTotal;
    perSet[s] = {
      scored: loaded[s].cases.length,
      code_errors: codeErrs,
      clean,
      non_code_errors: nonCodeTotal,
      caught,
      recall: codeErrs ? caught / codeErrs : null,
      false_alarms: fa,
      fpr: clean ? fa / clean : null,
      non_code_flagged: nonCodeFlagged,
    };
  }
  return {
    pooled: {
      scored: allCases.length,
      code_errors: poolCodeErrs,
      clean: poolClean,
      non_code_errors: poolNonCodeTotal,
      caught: poolCaught,
      recall: poolCodeErrs ? poolCaught / poolCodeErrs : null,
      false_alarms: poolFA,
      fpr: poolClean ? poolFA / poolClean : null,
      non_code_flagged: poolNonCodeFlagged,
    },
    per_set: perSet,
    ms_per_record_cpu: Number(arm1MsPerRecord.toFixed(6)),
    rows,
  };
}

function summarizeArm2(share: number, maxSeen: number) {
  const perSet: Record<string, any> = {};
  let poolCaught = 0, poolCodeErrs = 0, poolFA = 0, poolClean = 0, poolUnknown = 0;
  const rows: any[] = [];
  for (const s of targetSets) {
    let caught = 0, codeErrs = 0, fa = 0, clean = 0, unknown = 0;
    for (const c of loaded[s].cases) {
      const res = rarePairFlag(c.record, share, maxSeen);
      const flagged = res.flagged === true;
      if (res.flagged === null) unknown++;
      const codeErr = isCodeErr(c);
      const cl = isClean(c);
      if (codeErr) { codeErrs++; if (flagged) caught++; }
      else if (cl) { clean++; if (flagged) fa++; }
      rows.push({
        set: s,
        id: c.id,
        label_kind: codeErr ? 'code_error' : cl ? 'clean' : 'non_code_error',
        flagged,
        unknown: res.flagged === null,
        pair_seen: res.seen,
        psc_total: res.total,
        pair_share: res.ratio,
      });
    }
    poolCaught += caught; poolCodeErrs += codeErrs; poolFA += fa; poolClean += clean; poolUnknown += unknown;
    perSet[s] = {
      scored: loaded[s].cases.length,
      code_errors: codeErrs,
      clean,
      caught,
      recall: codeErrs ? caught / codeErrs : null,
      false_alarms: fa,
      fpr: clean ? fa / clean : null,
      unknown,
    };
  }
  return {
    threshold: { share, max_seen: maxSeen },
    pooled: {
      scored: allCases.length,
      code_errors: poolCodeErrs,
      clean: poolClean,
      caught: poolCaught,
      recall: poolCodeErrs ? poolCaught / poolCodeErrs : null,
      false_alarms: poolFA,
      fpr: poolClean ? poolFA / poolClean : null,
      unknown: poolUnknown,
    },
    per_set: perSet,
    ms_per_record_cpu: Number(arm2MsPerRecord.toFixed(6)),
    rows,
  };
}

const arm1Code = summarizeArm1(true);
const arm1All = summarizeArm1(false);

const result: Record<string, any> = {
  split,
  sets: Object.fromEntries(targetSets.map((s) => [s, { source: loaded[s].source, sha256: loaded[s].sha256, scored: loaded[s].cases.length }])),
  pair_counts_rows: pairLines.length,
  arm1_record_checks_code_only: arm1Code,
  arm1_record_checks_all_issues: arm1All,
};

if (split === 'dev') {
  const grid = [];
  for (const share of [0.001, 0.005, 0.01, 0.02, 0.05]) {
    for (const maxSeen of [0, 5, 25, 100]) {
      const s = summarizeArm2(share, maxSeen);
      grid.push({
        share,
        max_seen: maxSeen,
        caught: s.pooled.caught,
        code_errors: s.pooled.code_errors,
        recall: s.pooled.recall,
        false_alarms: s.pooled.false_alarms,
        clean: s.pooled.clean,
        fpr: s.pooled.fpr,
        per_set: s.per_set,
      });
    }
  }
  result.arm2_dev_grid = grid;
} else {
  if (frozenShare == null || frozenMaxSeen == null) {
    console.error('Blind split requires --share and --max-seen');
    process.exit(2);
  }
  result.arm2_rare_pairs = summarizeArm2(frozenShare, frozenMaxSeen);
}

if (outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
}

console.log(`Split=${split}`);
console.log('Arm 1 (code rules only):', JSON.stringify(arm1Code.pooled), `cpu_ms=${arm1Code.ms_per_record_cpu}`);
console.log('Arm 1 (all issues):     ', JSON.stringify(arm1All.pooled), `cpu_ms=${arm1All.ms_per_record_cpu}`);
if (split === 'dev') {
  console.log('\nArm 2 dev grid (pooled t3+fresh):');
  console.table(result.arm2_dev_grid.map((g: any) => ({
    share: g.share,
    max_seen: g.max_seen,
    caught: `${g.caught}/${g.code_errors}`,
    recall: `${(100 * g.recall).toFixed(1)}%`,
    alarms: `${g.false_alarms}/${g.clean}`,
    fpr: `${(100 * g.fpr).toFixed(1)}%`,
  })));
} else {
  console.log('Arm 2 (frozen):', JSON.stringify(result.arm2_rare_pairs.pooled), `cpu_ms=${result.arm2_rare_pairs.ms_per_record_cpu}`);
}
