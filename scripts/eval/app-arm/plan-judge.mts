/* eslint-disable @typescript-eslint/no-explicit-any -- run transcripts are untyped JSON */
/**
 * Blind pairwise action-plan judge (Eric 2026-12-15): is research mode on Haiku + harness as good at action plans as
 * Opus research mode (Opus + the same Mindy tools)? Reads the transcripts scripts/eval/app-arm/run.mts wrote, shows
 * each question's two plans to a judge of another family as Plan A / Plan B (order fixed per question and run), and
 * writes <runDir>/plan-judge.json plus a markdown table. Rubric, checks and pass mark: src/lib/evals/action-plan.ts.
 *
 * Usage (repo root):
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/plan-judge.mts <runDir> \
 *     --candidate research-haiku-5.5-harness --reference research-opus-5.5 \
 *     --prompts docs/benchmarks/action-plan/prompts.json [--runs 1,2,3] [--judge google/gemini-4-neon]
 * A pair with a missing or errored transcript on either side is skipped and listed, never scored; any skip makes the
 * verdict FAIL (all_pairs_graded), though the scores of the graded pairs are still reported.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makeJudge } from '../mcp-arm/grade-lib.mjs';
import { PLAN_JUDGE_SCHEMA, PLAN_JUDGE_SYSTEM, candidateFirst, planJudgeContent, scorePair, summarizePlans, CRITERIA, type PairRow, type PlanSide } from '../../../src/lib/evals/action-plan';

const runDir = process.argv[2];
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const candidate = arg('candidate', 'research-haiku-5.5-harness');
const reference = arg('reference', 'research-opus-5.5');
const runs = arg('runs', '1,2,3').split(',').map(Number);
const judgeModel = arg('judge', 'google/gemini-4-neon');
const promptsPath = arg('prompts', 'docs/benchmarks/action-plan/prompts.json');
if (!runDir) { console.error('usage: plan-judge.mts <runDir> --candidate A --reference B [--prompts file] [--runs 1,2,3] [--judge model]'); process.exit(2); }
if (/anthropic|claude/i.test(judgeModel)) { console.error('the judge must be another family than the Claude answers'); process.exit(2); }

const FIX = join(dirname(new URL(import.meta.url).pathname), '../../../tests/fixtures/claude-mcp-baseline');
const attachText = readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8');
const prompts: any[] = JSON.parse(readFileSync(promptsPath, 'utf8')).prompts;
const { rawCreate, cost } = makeJudge(judgeModel);

const load = (sys: string, id: string, run: number): any | null => {
  const f = join(runDir, sys, `${id}.r${run}.json`);
  if (!existsSync(f)) return null;
  const t = JSON.parse(readFileSync(f, 'utf8'));
  return t.error || !String(t.answer ?? '').trim() ? null : t;
};
const side = (sys: string, t: any): PlanSide => ({
  system: sys, answer: t.answer,
  evidence: (t.tool_calls ?? []).map((c: any) => `[${c.tool}]${c.truncated ? ' (cut short)' : ''} ${c.result_excerpt ?? ''}`).join('\n\n'),
  truncated: (t.tool_calls ?? []).some((c: any) => c.truncated === true),
});

const rows: PairRow[] = [];
const skipped: string[] = [];
for (const p of prompts) {
  for (const run of runs) {
    const c = load(candidate, p.id, run), r = load(reference, p.id, run);
    if (!c || !r) { skipped.push(`${p.id}.r${run} (${!c ? candidate : ''}${!c && !r ? ' + ' : ''}${!r ? reference : ''} missing or errored)`); continue; }
    const [first] = candidateFirst(p.id, run, candidate, reference);
    const [a, b] = first === candidate ? [side(candidate, c), side(reference, r)] : [side(reference, r), side(candidate, c)];
    const attachment = (p.attachments ?? []).length ? attachText : '';
    let row: PairRow;
    try {
      const out = await rawCreate({ system: PLAN_JUDGE_SYSTEM, schema: PLAN_JUDGE_SCHEMA, content: planJudgeContent(p.prompt, attachment, a, b) });
      row = scorePair(p.id, run, a, b, out, attachment, p.prompt);
    } catch (e) {
      skipped.push(`${p.id}.r${run} (judge error: ${String((e as Error)?.message ?? e).slice(0, 120)})`);
      continue;
    }
    rows.push(row);
    console.log(`${p.id}.r${run}: ${candidate} ${row.score[candidate]} vs ${reference} ${row.score[reference]} -> ${row.winner} (judge $${cost().toFixed(3)})`);
  }
}

const summary = summarizePlans(rows, candidate, reference, prompts.length * runs.length);
writeFileSync(join(runDir, 'plan-judge.json'), JSON.stringify({ judge: judgeModel, prompts: promptsPath, runs, judge_cost_usd: cost(), skipped, summary, rows }, null, 1));
const md = [
  `# Action plans: ${candidate} vs ${reference}`, '',
  `Judge ${judgeModel} (blind A/B), ${summary.pairs} of ${summary.expected_pairs} pairs graded, judge cost $${cost().toFixed(2)}. Skipped: ${skipped.length ? skipped.join('; ') : 'none'}.`, '',
  `**Verdict: ${summary.pass ? 'PASS' : 'FAIL'}**: ${Object.entries(summary.marks).map(([k, v]) => `${k} ${v ? 'yes' : 'NO'}`).join(', ')}.`, '',
  `Wins / ties / losses for ${candidate}: ${summary.wins} / ${summary.ties} / ${summary.losses}. Invented items: ${candidate} ${summary.invented[candidate]}, ${reference} ${summary.invented[reference]}. Unverifiable (tool result cut short, not counted): ${candidate} ${summary.unverifiable[candidate]}, ${reference} ${summary.unverifiable[reference]}.`, '',
  `| Criterion (0-2) | ${candidate} | ${reference} |`, '|---|---|---|',
  ...CRITERIA.map((c) => `| ${c.id} | ${summary.mean_criteria[candidate][c.id]} | ${summary.mean_criteria[reference][c.id]} |`),
  `| **total (of 12)** | **${summary.mean_score[candidate]}** | **${summary.mean_score[reference]}** |`, '',
  '| Question | Run | Score cand / ref | Winner | Invented cand / ref | Reason |', '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.question} | ${r.run} | ${r.score[candidate]} / ${r.score[reference]} | ${r.winner} | ${r.invented[candidate].join('; ') || '-'} / ${r.invented[reference].join('; ') || '-'} | ${r.reason.replace(/\|/g, '/')} |`),
  '', summary.worse_questions.length ? `Questions where ${candidate} lost every run: ${summary.worse_questions.join(', ')}.` : `No question where ${candidate} lost every run.`,
].join('\n');
writeFileSync(join(runDir, 'plan-judge.md'), md + '\n');
console.log(`\n${md}`);
