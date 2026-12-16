/* eslint-disable @typescript-eslint/no-explicit-any -- run transcripts are untyped JSON */
/**
 * Blind pairwise action-plan judge (Eric 2026-12-15): is research mode on Haiku + harness as good at action plans as
 * Opus research mode (Opus + the same Mindy tools)? Reads the transcripts scripts/eval/app-arm/run.mts wrote, shows
 * each question's two plans to a judge of another family as Plan A / Plan B, twice (once in each order, merged by
 * mergePasses against position bias), and writes <runDir>/<out>.json plus <out>.md (--out, default plan-judge). Rubric, checks and pass mark: src/lib/evals/action-plan.ts.
 *
 * Usage (repo root):
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/plan-judge.mts <runDir> \
 *     --candidate research-haiku-5.5-harness --reference research-opus-5.5 \
 *     --prompts docs/benchmarks/action-plan/prompts.json [--runs 1,2,3] [--judge google/gemini-4-neon]
 *
 * A pair with a missing, unreadable or errored transcript on either side, or a judge error, is skipped and listed,
 * never scored; any skip makes the verdict FAIL (all_pairs_graded), though the graded pairs are still reported.
 * Resumable: plan-judge.json is written after every pair; a re-run with the same judge, systems and prompt file keeps
 * the graded pairs (and their judge cost) and only judges the missing ones, or those whose inputs changed. A file
 * graded under another GRADING_VERSION (judge prompt, schema or software checks) is not reused at all.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { makeJudge } from '../mcp-arm/grade-lib.mjs';
import { GRADING_VERSION, PLAN_JUDGE_SCHEMA, PLAN_JUDGE_SYSTEM, candidateFirst, cell, mergePasses, planJudgeContent, scorePair, summarizePlans, CRITERIA, type PairRow, type PlanSide } from '../../../src/lib/evals/action-plan';

const runDir = process.argv[2];
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const candidate = arg('candidate', 'research-haiku-5.5-harness');
const reference = arg('reference', 'research-opus-5.5');
const runs = arg('runs', '1,2,3').split(',').map(Number);
const judgeModel = arg('judge', 'google/gemini-4-neon');
const promptsPath = resolve(arg('prompts', 'docs/benchmarks/action-plan/prompts.json'));
const die = (m: string) => { console.error(m); process.exit(2); };
if (!runDir) die('usage: plan-judge.mts <runDir> --candidate A --reference B [--prompts file] [--runs 1,2,3] [--judge model]');
if (!runs.length || runs.some((r) => !Number.isInteger(r) || r < 1) || new Set(runs).size !== runs.length) die(`--runs must be distinct positive integers, got ${arg('runs', '')}`);
if (candidate === reference) die('--candidate and --reference must differ');
const FAMILIES = [/anthropic|claude|opus|sonnet|haiku|fable/i, /google|gemini/i, /openai|gpt/i, /x-ai|grok/i];
const familyOf = (m: string) => FAMILIES.findIndex((re) => re.test(m));
if (familyOf(judgeModel) === 0) die('the judge must be another family than the Claude answers');

const FIX = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const prompts: any[] = JSON.parse(readFileSync(promptsPath, 'utf8')).prompts;
const attachmentText = (p: any) => (p.attachments ?? []).map((f: string) => readFileSync(join(FIX, f), 'utf8')).join('\n\n');
const { rawCreate, cost, unpriced } = makeJudge(judgeModel);

const load = (sys: string, id: string, run: number): any | null => {
  const f = join(runDir, sys, `${id}.r${run}.json`);
  if (!existsSync(f)) return null;
  let t: any;
  try { t = JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
  if (t.error || !String(t.answer ?? '').trim()) return null;
  // The app may not report the answer model on every turn: then the config name must name a known family.
  const model = String(t.model ?? '').trim() || (familyOf(sys) >= 0 ? sys : '');
  if (!model) die(`${f}: no answer model recorded and the config name ${sys} names no known model family, so the judge-family check cannot run`);
  if (model.toLowerCase() === judgeModel.toLowerCase() || (familyOf(model) >= 0 && familyOf(model) === familyOf(judgeModel))) die(`${f}: answer model ${model} is the judge or the judge's family`);
  return t;
};
/** Fingerprint of one pair's inputs: the question, attachment and both transcripts. */
const inputHash = (p: any, attachment: string, c: any, r: any) => createHash('sha256').update(JSON.stringify([p.prompt, attachment, c.answer, c.tool_calls, r.answer, r.tool_calls])).digest('hex').slice(0, 16);
/** A failed call is never evidence: the judge sees it tagged "(error)"; grounding and truncation use successful calls only. */
const side = (sys: string, t: any): PlanSide => {
  const calls: any[] = t.tool_calls ?? [];
  const ok = calls.filter((c) => c.tool_error !== true);
  return {
    system: sys, answer: t.answer,
    evidence: calls.map((c) => `[${c.tool}]${c.tool_error === true ? ' (error)' : c.truncated ? ' (cut short)' : ''} ${c.result_excerpt ?? ''}`).join('\n\n'),
    grounding: ok.map((c) => `[${c.tool}] ${c.result_excerpt ?? ''}`).join('\n\n'),
    truncated: ok.some((c) => c.truncated === true),
  };
};

// --out names the result files, so one run folder can hold one judgement per reference (e.g. vs Fable, vs Opus + connector).
const outName = arg('out', 'plan-judge');
if (!/^[\w.-]+$/.test(outName)) die(`--out must be a plain file name, got ${outName}`);
const outJson = join(runDir, `${outName}.json`);
const graded = new Map<string, PairRow>();
let priorCost = 0, priorUnpriced = 0;
if (existsSync(outJson)) {
  try {
    const prev = JSON.parse(readFileSync(outJson, 'utf8'));
    if (prev.grading_version === GRADING_VERSION && prev.judge === judgeModel && prev.prompts === promptsPath && JSON.stringify(prev.runs) === JSON.stringify(runs) && prev.summary?.candidate === candidate && prev.summary?.reference === reference) {
      for (const r of prev.rows ?? []) graded.set(`${r.question}:${r.run}`, r);
      priorCost = Number(prev.judge_cost_usd) || 0;
      priorUnpriced = Number(prev.judge_calls_unpriced) || 0;
      console.log(`resuming: ${graded.size} pairs already graded ($${priorCost.toFixed(3)})`);
    } else console.log('existing plan-judge.json is for another grading version, judge, prompt file, run list or pair of systems: starting fresh');
  } catch { console.log('existing plan-judge.json unreadable: starting fresh'); }
}

const expected = prompts.length * runs.length;
let skipped: string[] = [];
const rowsNow = () => prompts.flatMap((p) => runs.map((r) => graded.get(`${p.id}:${r}`))).filter((r): r is PairRow => !!r);
const save = () => writeFileSync(outJson, JSON.stringify({
  grading_version: GRADING_VERSION, judge: judgeModel, prompts: promptsPath, runs, judge_cost_usd: priorCost + cost(), judge_calls_unpriced: priorUnpriced + unpriced(),
  skipped, summary: summarizePlans(rowsNow(), candidate, reference, expected), rows: rowsNow(),
}, null, 1));

for (const p of prompts) {
  for (const run of runs) {
    const c = load(candidate, p.id, run), r = load(reference, p.id, run);
    const attachment = attachmentText(p);
    const prev = graded.get(`${p.id}:${run}`);
    if (prev && c && r && prev.transcripts === inputHash(p, attachment, c, r)) continue;
    if (prev) graded.delete(`${p.id}:${run}`);
    if (!c || !r) { skipped.push(`${p.id}.r${run} (${!c ? candidate : ''}${!c && !r ? ' + ' : ''}${!r ? reference : ''} missing, unreadable or errored)`); save(); continue; }
    const [first] = candidateFirst(p.id, run, candidate, reference);
    const [a, b] = first === candidate ? [side(candidate, c), side(reference, r)] : [side(reference, r), side(candidate, c)];
    try {
      const judge = async (x: PlanSide, y: PlanSide) => scorePair(p.id, run, x, y, await rawCreate({ system: PLAN_JUDGE_SYSTEM, schema: PLAN_JUDGE_SCHEMA, content: planJudgeContent(p.prompt, attachment, x, y) }), attachment, p.prompt);
      const row = { ...mergePasses(await judge(a, b), await judge(b, a)), transcripts: inputHash(p, attachment, c, r) };
      graded.set(`${p.id}:${run}`, row);
      console.log(`${p.id}.r${run}: ${candidate} ${row.score[candidate]} vs ${reference} ${row.score[reference]} -> ${row.winner} (judge $${(priorCost + cost()).toFixed(3)})`);
    } catch (e) {
      skipped.push(`${p.id}.r${run} (judge error: ${String((e as Error)?.message ?? e).slice(0, 120)})`);
    }
    save();
  }
}
skipped = skipped.filter((s) => !graded.has(s.replace(/\.r(\d+) .*/, ':$1')));
save();

const rows = rowsNow();
const summary = summarizePlans(rows, candidate, reference, expected);
const totalCost = priorCost + cost(), unpricedCalls = priorUnpriced + unpriced();
const list = (xs: string[] | undefined) => (xs?.length ? xs.map(cell).join('; ') : '-');
const md = [
  `# Action plans: ${candidate} vs ${reference}`, '',
  `Judge ${judgeModel} (blind A/B, each pair judged in both orders), ${summary.pairs} of ${summary.expected_pairs} pairs graded, judge cost $${totalCost.toFixed(2)}${unpricedCalls ? ` plus ${unpricedCalls} call(s) with no price reported` : ''}. Skipped: ${skipped.length ? skipped.map(cell).join('; ') : 'none'}.`, '',
  `**Verdict: ${summary.pass ? 'PASS' : 'FAIL'}**: ${Object.entries(summary.marks).map(([k, v]) => `${k} ${v ? 'yes' : 'NO'}`).join(', ')}.`, '',
  `Wins / ties / losses for ${candidate}: ${summary.wins} / ${summary.ties} / ${summary.losses}. Invented items: ${candidate} ${summary.invented[candidate]}, ${reference} ${summary.invented[reference]}. Unverifiable (a tool result was cut short): ${candidate} ${summary.unverifiable[candidate]}, counted against it on no_more_invented; ${reference} ${summary.unverifiable[reference]}, not counted. Order disagreements (the two orders named different winners, merged to a tie): ${summary.order_disagreements} of ${summary.pairs}.`, '',
  `| Criterion (0-2) | ${candidate} | ${reference} |`, '|---|---|---|',
  ...CRITERIA.map((c) => `| ${c.id} | ${summary.mean_criteria[candidate][c.id]} | ${summary.mean_criteria[reference][c.id]} |`),
  `| **total (of 12)** | **${summary.mean_score[candidate]}** | **${summary.mean_score[reference]}** |`, '',
  '| Question | Run | Score cand / ref | Winner | Orders agree | Invented cand / ref | Unverifiable cand / ref | Reason |', '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.question} | ${r.run} | ${r.score[candidate]} / ${r.score[reference]} | ${r.winner} | ${r.agreed === false ? 'no' : 'yes'} | ${list(r.invented[candidate])} / ${list(r.invented[reference])} | ${list(r.unverifiable?.[candidate])} / ${list(r.unverifiable?.[reference])} | ${cell(r.reason)} |`),
  '', summary.worse_questions.length ? `Questions where ${candidate} lost every run by 1+ point on average: ${summary.worse_questions.join(', ')}.` : `No question where ${candidate} lost every run by 1+ point on average.`,
].join('\n');
writeFileSync(join(runDir, `${outName}.md`), md + '\n');
console.log(`\n${md}`);
