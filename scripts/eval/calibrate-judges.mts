/**
 * Calibrate two cross-family AI judges against human labels, per failure class (data-loop plan W6-1).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/calibrate-judges.mts \
 *     --labels <export.json> --judges <maker/model>,<maker/model> [--out <dir>] [--max-calls 2000] [--dry-run]
 *     [--allow-high-unknown] [--write-results]
 *
 * Input (validated at the boundary, every problem listed): { dataset: DatasetMeta (labelled_by.type "human"),
 * labels: [{ message_id, verdict: pass|fail|cannot_verify, failure_class (a frozen class or other_unclassified on a fail, else null),
 * answering_model, question, answer, evidence }] }.
 *
 * PAID: every (answer, class) item is judged by both judges through OpenRouter with data collection denied (customer
 * text goes only to providers that do not store or train on it). --dry-run prints the plan and the call count only.
 *
 * Output goes to --out (default: a new folder under the OS temp dir). A path inside this repository is refused: the
 * committed evals/calibration/judge-trust.json is a reviewed copy of the candidate written here, never a direct write.
 *   report.json                    per class and judge: counts, AC1, κ, recall + Wilson 95%, precision, status, reasons,
 *                                  judge-vs-judge disagreement, judge errors; judge models + rubric hashes
 *   judge-trust.candidate.json     the trust table (only when the run is not a set-up failure)
 *   results.json                   per-item verdicts by message id (only with --write-results; refused on a blind set)
 * No answer, question or evidence text is written anywhere, and no judge or provider text either: a judge error is
 * recorded as a fixed tag only (invalid_json, invalid_verdict, judge_stopped:<reason>, http_<status>, network_error).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Anthropic from '@anthropic-ai/sdk';
import {
  CALIBRATION_BAR, CLASS_JUDGE_SCHEMA, CLASS_JUDGE_SYSTEM, JUDGE_TRUST_SCHEMA_VERSION, buildTrustEntry, classCalibrationSet,
  classJudgePrompt, classJudgeRubricSha256, classifyJudgeError, isInsideDir, judgePanelRefusal, nearestExisting, parseClassJudgeReply,
  serializeJudgeTrust, validateCalibrationLabels, type CalibrationLabel, type JudgeErrorTag, type JudgeTrustEntry, type JudgeTrustTable, type LabelVerdict,
} from '../../src/lib/evals/calibration';
import { datasetBanner, perCaseOutputRefusal, readDatasetMeta, runTripwire, type DatasetMeta } from '../../src/lib/evals/dataset-status';
import { FAILURE_CLASSES } from '../../src/lib/evals/failure-taxonomy';
import { isOpenRouterJudge, openRouterJudgeClient } from '../../src/lib/chat/eval/benchmark-judge';
import { modelFamily } from '../../src/lib/chat/eval/quality-sample-judge';
import { recordLlmUsage } from '../../src/lib/llm/usage-cost';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);
const die = (msg: string, code = 2): never => { console.error(msg); process.exit(code); };

// ---- inputs -------------------------------------------------------------------------------------------------------
const labelsPath = arg('labels') ?? die('--labels <export.json> is required');
const judges = (arg('judges') ?? die('--judges <maker/model>,<maker/model> is required')).split(',').map((s) => s.trim()).filter(Boolean);
if (judges.length !== 2) die(`exactly two judges are required (got ${judges.length})`);
for (const j of judges) if (!isOpenRouterJudge(j)) die(`judge ${j} is not an OpenRouter <maker>/<model>: data collection cannot be denied`);
const maxCalls = Number(arg('max-calls') ?? 2000);
if (!Number.isInteger(maxCalls) || maxCalls <= 0) die('--max-calls must be a positive integer');

// ---- output folder: never inside the repo ---------------------------------------------------------------------------
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = resolve(arg('out') ?? join(tmpdir(), `judge-calibration-${stamp}`));
if (isInsideDir(realpathSync(ROOT), nearestExisting(outDir))) die(`--out ${outDir} is inside the repository: write the candidate outside it and commit a reviewed copy`);

const raw = readFileSync(labelsPath);
let parsed: unknown;
try { parsed = JSON.parse(raw.toString('utf8')); } catch (e) { die(`${labelsPath}: not JSON (${(e as Error).message})`); }
let meta!: DatasetMeta;
try { meta = readDatasetMeta(parsed, labelsPath); } catch (e) { die((e as Error).message); }
if (meta.labelled_by.type !== 'human') die(`${labelsPath}: dataset.labelled_by.type is "${meta.labelled_by.type}": judges are calibrated against human labels only`);
const refusal = perCaseOutputRefusal(meta, labelsPath, argv);
if (refusal) die(refusal);
const banner = datasetBanner(meta, labelsPath);
if (banner) console.log(banner);

const classIds = FAILURE_CLASSES.map((c) => c.id);
if (!classIds.length) die('no frozen failure classes in src/lib/evals/failure-taxonomy.ts (taxonomy is still open coding): nothing to calibrate');
const v = validateCalibrationLabels((parsed as { labels?: unknown }).labels, classIds);
if (!v.ok) die(`${labelsPath}: ${v.errors.length} invalid label(s):\n  ${v.errors.slice(0, 50).join('\n  ')}`);
const labels = (v as { labels: CalibrationLabel[] }).labels;

const panel = judgePanelRefusal(judges, labels.map((l) => l.answering_model));
if (panel) die(panel);

// ---- plan -----------------------------------------------------------------------------------------------------------
type Task = { family: string; cls: (typeof FAILURE_CLASSES)[number]; rubric: string; set: ReturnType<typeof classCalibrationSet> };
const families = [...new Set(labels.map((l) => modelFamily(l.answering_model)))].sort();
const tasks: Task[] = [];
for (const family of families) for (const cls of FAILURE_CLASSES) {
  tasks.push({ family, cls, rubric: classJudgeRubricSha256(cls), set: classCalibrationSet(labels.filter((l) => modelFamily(l.answering_model) === family), cls.id) });
}
const calls = tasks.reduce((n, t) => n + t.set.length, 0) * judges.length;
console.log(`${labels.length} labels · ${families.length} answering famil${families.length === 1 ? 'y' : 'ies'} (${families.join(', ')}) · ${FAILURE_CLASSES.length} class(es) · judges ${judges.join(' + ')} · ${calls} judge call(s)`);
if (flag('dry-run')) process.exit(0);
if (calls > maxCalls) die(`${calls} judge calls exceed --max-calls ${maxCalls}; raise it deliberately (each call is paid)`);

// ---- judging --------------------------------------------------------------------------------------------------------
const client = openRouterJudgeClient(undefined, fetch, { dataCollection: 'deny' }) as Pick<Anthropic, 'messages'>;
type Outcome = { verdict: LabelVerdict; error: JudgeErrorTag | null };
async function judgeOne(model: string, cls: Task['cls'], l: CalibrationLabel): Promise<Outcome> {
  try {
    const msg = await client.messages.create({
      model, max_tokens: 800, system: CLASS_JUDGE_SYSTEM,
      output_config: { format: { type: 'json_schema', schema: CLASS_JUDGE_SCHEMA as unknown as Record<string, unknown> } },
      messages: [{ role: 'user', content: classJudgePrompt(cls, l) }],
    } as Anthropic.MessageCreateParamsNonStreaming);
    const usage = msg.usage as (Anthropic.Usage & { cost_usd?: number }) | undefined;
    void recordLlmUsage({ tool: 'eval_judge', job: 'calibration', provider: 'openrouter', model, usage, ...(usage?.cost_usd != null ? { costUsd: usage.cost_usd } : {}) });
    if (msg.stop_reason === 'refusal' || msg.stop_reason === 'max_tokens') throw new Error(`judge stopped: ${msg.stop_reason}`);
    const text = msg.content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.TextBlock).text).join('');
    return { verdict: parseClassJudgeReply(text).verdict, error: null };
  } catch (e) {
    // An error is undecided: excluded like cannot_verify, counted, and tripwired. Never a pass. Only a fixed tag is kept:
    // an error message can carry judge or provider text that echoes the customer's question, answer or evidence.
    return { verdict: 'cannot_verify', error: classifyJudgeError(e) };
  }
}
async function pool<T, R>(xs: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i]); } }));
  return out;
}

const calibratedAt = new Date().toISOString();
const entries: JudgeTrustEntry[] = [];
const perJudge = new Map<string, { judged: number; errors: number; cannot_verify: number }>(judges.map((j) => [j, { judged: 0, errors: 0, cannot_verify: 0 }]));
const results: Array<{ family: string; failure_class: string; message_id: string; human: LabelVerdict; judges: Record<string, LabelVerdict> }> = [];
const errorSamples: string[] = [];
const errorCounts: Record<string, Record<string, number>> = Object.fromEntries(judges.map((j) => [j, {}]));
for (const t of tasks) {
  const verdicts: Record<string, Outcome[]> = {};
  for (const j of judges) {
    verdicts[j] = await pool(t.set, 4, (it) => judgeOne(j, t.cls, it.label));
    const s = perJudge.get(j)!;
    for (const o of verdicts[j]) { s.judged += 1; if (o.error) { s.errors += 1; errorCounts[j][o.error] = (errorCounts[j][o.error] ?? 0) + 1; if (errorSamples.length < 5) errorSamples.push(`${j}: ${o.error}`); } else if (o.verdict === 'cannot_verify') s.cannot_verify += 1; }
  }
  judges.forEach((j, k) => {
    const other = judges[1 - k];
    entries.push(buildTrustEntry({
      judge: j, rubric_sha256: t.rubric, failure_class: t.cls.id, answering_family: t.family, calibrated_at: calibratedAt,
      items: t.set.map((it, i) => ({ human: it.human, judge: verdicts[j][i].verdict })),
      other: { judge: other, verdicts: verdicts[other].map((o) => o.verdict) },
    }));
  });
  t.set.forEach((it, i) => results.push({ family: t.family, failure_class: t.cls.id, message_id: it.label.message_id, human: it.human, judges: Object.fromEntries(judges.map((j) => [j, verdicts[j][i].verdict])) }));
}

// ---- tripwire, report, candidate --------------------------------------------------------------------------------------
const trips = judges.map((j) => { const s = perJudge.get(j)!; const w = runTripwire({ total: s.judged, undecided: s.errors + s.cannot_verify, allowHighUnknown: flag('allow-high-unknown') }); return w ? `${j}: ${w}` : null; }).filter((x): x is string => !!x);
mkdirSync(outDir, { recursive: true });
const datasetSha = createHash('sha256').update(raw).digest('hex');
const report = {
  generated_at: calibratedAt,
  labels_file_sha256: datasetSha,
  dataset: meta,
  bar: CALIBRATION_BAR,
  judges: judges.map((j) => ({ model: j, family: modelFamily(j), ...perJudge.get(j)! })),
  rubrics: Object.fromEntries(FAILURE_CLASSES.map((c) => [c.id, classJudgeRubricSha256(c)])),
  setup_failure: trips.length ? trips : null,
  judge_error_samples: errorSamples,
  judge_error_counts: errorCounts,
  entries: entries.map((e) => ({ judge: e.judge, failure_class: e.failure_class, answering_family: e.answering_family, status: e.status, reasons: e.reasons, metrics: e.metrics, judge_vs_judge: e.judge_vs_judge })),
};
writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
if (flag('write-results')) writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);

const f3 = (x: number | null) => (x === null ? '  —  ' : x.toFixed(3));
for (const e of entries) {
  const m = e.metrics;
  console.log(`${e.status.padEnd(12)} ${e.failure_class} · ${e.answering_family} · ${e.judge}  n=${m.n_total} (fail ${m.n_fail}/pass ${m.n_pass}, cannot_verify ${m.n_cannot_verify})  recall ${f3(m.fail_recall)} [${f3(m.fail_recall_wilson95?.low ?? null)}–${f3(m.fail_recall_wilson95?.high ?? null)}]  precision ${f3(m.fail_precision)}  AC1 ${f3(m.ac1)}  κ ${f3(m.kappa)}  j-v-j ${f3(e.judge_vs_judge?.rate ?? null)}${e.reasons.length ? `  — ${e.reasons.join('; ')}` : ''}`);
}
if (trips.length) {
  console.error(`SET-UP FAILURE, no trust table written:\n  ${trips.join('\n  ')}\n→ ${join(outDir, 'report.json')}`);
  process.exit(1);
}
const table: JudgeTrustTable = {
  schema_version: JUDGE_TRUST_SCHEMA_VERSION,
  generated_at: calibratedAt,
  generated_by: 'scripts/eval/calibrate-judges.mts',
  bar: CALIBRATION_BAR,
  dataset: { meta: meta, sha256: datasetSha, n_labels: labels.length },
  judges,
  entries,
};
writeFileSync(join(outDir, 'judge-trust.candidate.json'), serializeJudgeTrust(table));
console.log(`→ ${outDir} (report.json, judge-trust.candidate.json${flag('write-results') ? ', results.json' : ''}). Nothing in the repo changed; commit a reviewed copy as evals/calibration/judge-trust.json.`);
