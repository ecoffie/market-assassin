/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter, the MCP server and run transcripts */
/**
 * Pooled-bar grader for the "model + Mindy MCP" arm (no single model is the reference).
 * Per prompt and run:
 *  1. Extract each answer's specific facts, keeping only those its OWN tool results support (the judge must quote the
 *     tool result; the quote is checked in software, as in src/lib/chat/eval/benchmark-judge.ts).
 *  2. Merge every system's grounded facts into one deduplicated list (one judge call; ids checked in software).
 *  3. Coverage = share of the merged list each system stated; decision-critical = open notice, incumbent, end date,
 *     contracting officer/contact, eligibility gate.
 * Plus, per answer: deterministic ungrounded figures/contacts (benchmark-grade.ts factViolations) and invented
 * entities (benchmark-judge.ts, baseline null). Judge: Gemini 4 Neon via OpenRouter (not a candidate).
 * Usage (repo root): npx tsx scripts/eval/mcp-arm/grade-pooled.mts <runDir> [--runs 1,2,3] [--judge google/gemini-4-hydrogen|google/gemini-4-neon] [--prompts <file>]
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { judgeBenchmark, contains, DECISION_CRITICAL_KINDS } from '../../../src/lib/chat/eval/benchmark-judge';
import { customerInput, customerViolations } from '../../../src/lib/evals/research-coverage';
import { makeJudge, EXTRACT, EXTRACT_SCHEMA, MERGE, MERGE_SCHEMA } from './grade-lib.mjs';

const runDir = process.argv[2];
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const runs = arg('runs', '1,2,3').split(',');
// Default judge: Gemini 4 Hydrogen (decided 2026-12-13 from two agreement checks vs Neon: identical setup ranking,
// rank correlation 1.0 on the held-out set, half the cost; it counts ~10% fewer facts and ~26% fewer unsupported
// claims than Neon). Never compare numbers graded by different judges: the judge is recorded in every output.
const judgeModel = arg('judge', 'google/gemini-4-hydrogen');
const FIX = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const attach = readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8');
/** Prompts: the B-prompt fixture, or with --prompts a file holding `held_out_questions` (the frozen set) or `prompts`. */
function loadPrompts(path: string | undefined, fixtureDir: string): { prompts: any[]; questionIsInput: boolean } {
  if (!path) return { prompts: JSON.parse(readFileSync(join(fixtureDir, 'prompts.json'), 'utf8')).prompts.filter((p: any) => /^B\d+$/.test(p.id)), questionIsInput: false };
  const j = JSON.parse(readFileSync(path, 'utf8'));
  // Only a file that opts in (docs/benchmarks/research-coverage/candidates.json) treats the question as customer input;
  // earlier sets keep grading exactly as before, so their recorded numbers stay comparable.
  return { prompts: j.held_out_questions ?? j.prompts ?? [], questionIsInput: j.question_counts_as_customer_input === true };
}
const { prompts, questionIsInput } = loadPrompts(arg('prompts', ''), FIX);
const { rawCreate, shim, cost } = makeJudge(judgeModel);

const evidenceOf = (t: any) => t.tool_calls.map((c: any) => `[${c.tool}] ${c.result_excerpt}`).join('\n\n');
const systems = readdirSync(runDir).filter((d) => statSync(join(runDir, d)).isDirectory());
const results: any[] = [];

async function gradeCell(p: any, run: string) {
  const answers = systems.map((s) => {
    const f = join(runDir, s, `${p.id}.r${run}.json`);
    return existsSync(f) ? { s, t: JSON.parse(readFileSync(f, 'utf8')) } : null;
  }).filter(Boolean) as Array<{ s: string; t: any }>;
  const per: Record<string, any> = {};
  await Promise.all(answers.map(async ({ s, t }) => {
    const row: any = { system: s, cost_usd: t.cost_usd, seconds: t.seconds, tools: t.tool_calls.length, words: (t.answer || '').split(/\s+/).filter(Boolean).length };
    per[s] = row;
    if (t.error || !t.answer) { row.failed = t.error || 'no answer'; row.facts = []; return; }
    const ev = evidenceOf(t);
    // A multi-turn transcript lists every customer message (`turns`): facts the customer stated in any of them count.
    const input = customerInput(Array.isArray(t.turns) ? { ...p, prompt: t.turns.join('\n\n') } : p, attach, questionIsInput);
    row.ungrounded = customerViolations(t.answer, ev, input);
    try {
      const ex = await rawCreate({ system: EXTRACT, schema: EXTRACT_SCHEMA, content: `ANSWER:\n${t.answer}\n\nTOOL RESULTS:\n${ev || '(no tools called)'}` });
      row.facts = (ex.facts ?? []).filter((f: any) => f.supported && contains(ev, f.evidence_quote)).map((f: any) => ({ fact: f.fact, kind: f.kind }));
      row.claimed_unsupported = (ex.facts ?? []).filter((f: any) => !(f.supported && contains(ev, f.evidence_quote))).length;
      const j = await judgeBenchmark({ ask: { answer: t.answer, evidence: ev, attachments: input.stated }, baseline: null }, { client: shim, model: judgeModel, answeringModel: t.model });
      row.invented = j.invented_entities;
    } catch (e: any) { row.judge_error = e.message; row.facts = row.facts ?? []; }
  }));
  // Unknown is never zero: if the judge failed for every answer, stop instead of recording an empty pool as a score.
  const graded = Object.values(per).filter((r: any) => !r.failed);
  if (graded.length && graded.every((r: any) => r.judge_error)) throw new Error(`judge failed on every answer of ${p.id} r${run}: ${graded[0].judge_error}`);
  const ids: Record<string, { s: string; kind: string }> = {};
  const lines: string[] = [];
  for (const s of Object.keys(per)) per[s].facts.forEach((f: any, i: number) => { const id = `${s}#${i}`; ids[id] = { s, kind: f.kind }; lines.push(`${id} | ${f.kind} | ${f.fact}`); });
  const clusters: Array<{ canonical: string; kind: string; members: string[] }> = [];
  if (lines.length) {
    const m = await rawCreate({ system: MERGE, schema: MERGE_SCHEMA, content: lines.join('\n') });
    const used = new Set<string>();
    for (const c of m.clusters ?? []) {
      const members = (c.ids ?? []).filter((id: string) => ids[id] && !used.has(id));
      members.forEach((id: string) => used.add(id));
      if (members.length) clusters.push({ canonical: c.canonical, kind: c.kind, members });
    }
    for (const id of Object.keys(ids)) if (!used.has(id)) clusters.push({ canonical: id, kind: ids[id].kind, members: [id] }); // never drop a fact
  }
  const crit = clusters.filter((c) => DECISION_CRITICAL_KINDS.has(c.kind as any));
  for (const s of Object.keys(per)) {
    const has = (c: any) => c.members.some((id: string) => ids[id].s === s);
    Object.assign(per[s], { pool: clusters.length, covered: clusters.filter(has).length, pool_critical: crit.length, covered_critical: crit.filter(has).length });
    delete per[s].facts;
  }
  results.push({ prompt: p.id, run, clusters, systems: per });
  console.log(`${p.id} r${run}: pool ${clusters.length} (${crit.length} critical) ` + Object.entries(per).map(([s, r]: any) => `${s}=${r.covered}`).join(' '));
}

const cells: Array<[any, string]> = [];
for (const r of runs) for (const p of prompts) cells.push([p, r]);
// A case marked grader 'rubric' (docs/benchmarks/research-coverage) may rightly answer with no tools, so tool-backed
// fact counts would misread it: it is listed as unscored, never as a pass or a fail, until its rubric grader exists.
const unscored: string[] = [];
for (const [p, r] of cells) {
  if (p.grader === 'rubric') { unscored.push(`${p.id} r${r}`); continue; }
  await gradeCell(p, r); // one cell at a time: ~14 judge calls each, under the rate limit
}
if (unscored.length) console.log(`unscored (needs a rubric grader): ${unscored.length} cells: ${unscored.join(', ')}`);
writeFileSync(join(runDir, 'grades-pooled.json'), JSON.stringify({ judge: judgeModel, judge_cost_usd: cost(), runs, results, ...(unscored.length ? { unscored_rubric: unscored } : {}) }, null, 1));
console.log(`done, judge cost ~$${cost().toFixed(2)}`);
