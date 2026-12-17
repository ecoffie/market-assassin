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
 * Only cells with at least one answer on disk are graded. A cell answered by one arm gets its per-answer checks but no
 * pool (coverage needs two or more arms; with one it would always read 100%), so its pool fields are null.
 * Each graded cell is appended to <runDir>/grades-pooled.cells.jsonl (a file, so no other reader of the run folder
 * mistakes it for an arm) and reused on a re-run, so a stopped run resumes. --budget (USD, default 20) stops before the next cell once the judge bill reaches
 * it; grades-pooled.json then says `stopped: "budget"` and lists the cells left.
 * A saved cell is keyed by judge, grader revision, the case's grading inputs and the bytes of every answer in it, so a
 * changed transcript or case is graded again. Judge spend of every pass goes to grades-pooled.ledger.jsonl (totals
 * over all passes, unpriced calls included, even for cells that were not saved).
 * Usage (repo root): npx tsx scripts/eval/mcp-arm/grade-pooled.mts <runDir> [--runs 1,2,3] [--judge google/gemini-4-hydrogen|google/gemini-4-neon] [--prompts <file>] [--budget 20]
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { judgeBenchmark, contains, DECISION_CRITICAL_KINDS } from '../../../src/lib/chat/eval/benchmark-judge';
import { customerInput, customerViolations } from '../../../src/lib/evals/research-coverage';
import { cellsToGrade, needsMerge } from '../../../src/lib/evals/pooled-grading';
import { makeJudge, EXTRACT, EXTRACT_WITH_INPUT, EXTRACT_SCHEMA, MERGE, MERGE_SCHEMA } from './grade-lib.mjs';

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
const budget = Number(arg('budget', '20'));
if (!(budget > 0)) { console.error('--budget must be a positive number of USD'); process.exit(2); }
const { rawCreate, shim, cost, unpriced } = makeJudge(judgeModel);

const evidenceOf = (t: any) => t.tool_calls.map((c: any) => `[${c.tool}] ${c.result_excerpt}`).join('\n\n');
const systems = readdirSync(runDir).filter((d) => statSync(join(runDir, d)).isDirectory());
const results: any[] = [];
const cellFile = join(runDir, 'grades-pooled.cells.jsonl');
/** Saved cells by `<id> r<run>`; the last line for a cell wins (a regraded cell is appended again). */
const saved = new Map<string, { key: string; cell: any }>(
  existsSync(cellFile) ? readFileSync(cellFile, 'utf8').split('\n').filter(Boolean).map((l) => { const c = JSON.parse(l); return [`${c.cell.prompt} r${c.cell.run}`, c]; }) : [],
);
const answeredBy = (id: string, run: string) => systems.filter((s) => existsSync(join(runDir, s, `${id}.r${run}.json`)));
/** Bump when grading logic changes, so saved cells from older code are graded again. */
const GRADER_REVISION = 4;
const sha = (x: string) => createHash('sha256').update(x).digest('hex');
/**
 * What a saved cell depends on: judge, grader revision, the case's grading inputs and every answering transcript's
 * bytes. A regenerated transcript or a corrected question/reference changes it, so a stale grade is never reused.
 */
const cellKey = (p: any, run: string) => sha(JSON.stringify({
  judgeModel, GRADER_REVISION, questionIsInput,
  input: { prompt: p.prompt ?? null, attachments: p.attachments ?? null, reference: p.reference ?? null, grader: p.grader ?? null },
  answers: answeredBy(p.id, run).sort().map((s) => [s, sha(readFileSync(join(runDir, s, `${p.id}.r${run}.json`), 'utf8'))]),
}));
/** Judge spend of every pass, kept apart from the reusable cells so a retried or discarded cell's spend still counts. */
const ledger = join(runDir, 'grades-pooled.ledger.jsonl');
function ledgerTotals(): { usd: number; unpriced: number } {
  if (!existsSync(ledger)) return { usd: 0, unpriced: 0 };
  return readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .reduce((t, e) => ({ usd: t.usd + (Number(e.cost_usd) || 0), unpriced: t.unpriced + (Number(e.unpriced) || 0) }), { usd: 0, unpriced: 0 });
}

async function gradeCell(p: any, run: string) {
  const answers = answeredBy(p.id, run).map((s) => ({ s, t: JSON.parse(readFileSync(join(runDir, s, `${p.id}.r${run}.json`), 'utf8')) }));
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
      // For a prompt file that opts in, the customer's own input (question, attached file, public reference) also
      // supports a fact, so an answer that repeats it is not counted as claiming something unsupported.
      const withInput = questionIsInput && !!input.stated;
      const content = `ANSWER:\n${t.answer}\n\nTOOL RESULTS:\n${ev || '(no tools called)'}` + (withInput ? `\n\nCUSTOMER INPUT:\n${input.stated}` : '');
      const ex = await rawCreate({ system: withInput ? EXTRACT_WITH_INPUT : EXTRACT, schema: EXTRACT_SCHEMA, content });
      const src = withInput ? `${ev}\n\n${input.stated}` : ev;
      row.facts = (ex.facts ?? []).filter((f: any) => f.supported && contains(src, f.evidence_quote)).map((f: any) => ({ fact: f.fact, kind: f.kind }));
      row.claimed_unsupported = (ex.facts ?? []).filter((f: any) => !(f.supported && contains(src, f.evidence_quote))).length;
      const j = await judgeBenchmark({ ask: { answer: t.answer, evidence: ev, attachments: input.stated }, baseline: null }, { client: shim, model: judgeModel, answeringModel: t.model });
      row.invented = j.invented_entities;
    } catch (e: any) { row.judge_error = e.message; row.facts = row.facts ?? []; }
  }));
  // Unknown is never zero: if the judge failed for every answer, stop instead of recording an empty pool as a score.
  const graded = Object.values(per).filter((r: any) => !r.failed);
  if (graded.length && graded.every((r: any) => r.judge_error)) throw new Error(`judge failed on every answer of ${p.id} r${run}: ${graded[0].judge_error}`);
  const ids: Record<string, { s: string; kind: string; fact: string }> = {};
  const lines: string[] = [];
  for (const s of Object.keys(per)) per[s].facts.forEach((f: any, i: number) => { const id = `${s}#${i}`; ids[id] = { s, kind: f.kind, fact: f.fact }; lines.push(`${id} | ${f.kind} | ${f.fact}`); });
  const clusters: Array<{ canonical: string; kind: string; members: string[] }> = [];
  // One arm alone has nothing to be compared with; and if the judge failed on any answer its facts are unknown, so the
  // pool would be incomplete and that arm's coverage would read 0: no pool then either (the cell is regraded later).
  const pooled = answers.length >= 2 && !Object.values(per).some((r: any) => r.judge_error);
  if (pooled && needsMerge(Object.fromEntries(Object.entries(per).map(([s, r]: any) => [s, r.facts.length])))) {
    const m = await rawCreate({ system: MERGE, schema: MERGE_SCHEMA, content: lines.join('\n') });
    const used = new Set<string>();
    for (const c of m.clusters ?? []) {
      const members = (c.ids ?? []).filter((id: string) => ids[id] && !used.has(id));
      members.forEach((id: string) => used.add(id));
      if (members.length) clusters.push({ canonical: c.canonical, kind: c.kind, members });
    }
    for (const id of Object.keys(ids)) if (!used.has(id)) clusters.push({ canonical: ids[id].fact, kind: ids[id].kind, members: [id] }); // never drop a fact
  } else for (const id of Object.keys(ids)) clusters.push({ canonical: ids[id].fact, kind: ids[id].kind, members: [id] }); // nothing to merge: keep every grounded fact (grade-add.mts builds on clusters), coverage stays null when not pooled
  const crit = clusters.filter((c) => DECISION_CRITICAL_KINDS.has(c.kind as any));
  for (const s of Object.keys(per)) {
    const has = (c: any) => c.members.some((id: string) => ids[id].s === s);
    if (pooled) Object.assign(per[s], { pool: clusters.length, covered: clusters.filter(has).length, pool_critical: crit.length, covered_critical: crit.filter(has).length });
    else Object.assign(per[s], { pool: null, covered: null, pool_critical: null, covered_critical: null, grounded_facts: per[s].facts.length });
    delete per[s].facts;
  }
  const cell = { prompt: p.id, run, clusters, systems: per };
  results.push(cell);
  // A cell with a judge error is not saved, so a re-run grades it again instead of keeping it ungraded.
  if (Object.values(per).some((r: any) => r.judge_error)) { console.log(`${p.id} r${run}: judge error on an answer, not saved`); return; }
  const entry = { key: cellKey(p, run), cell };
  appendFileSync(cellFile, JSON.stringify(entry) + '\n');
  saved.set(`${p.id} r${run}`, entry);
  console.log(`${p.id} r${run}: ` + (pooled ? `pool ${clusters.length} (${crit.length} critical) ` + Object.entries(per).map(([s, r]: any) => `${s}=${r.covered}`).join(' ') : `one arm (${answers[0].s}), no pool`));
}

/** A saved cell is reused only when nothing it was graded from has changed (cellKey). */
function savedCell(p: any, run: string): any | null {
  const c = saved.get(`${p.id} r${run}`);
  return c && c.key === cellKey(p, run) ? c.cell : null;
}

// A case marked grader 'rubric' (docs/benchmarks/research-coverage) may rightly answer with no tools, so tool-backed
// fact counts would misread it: it is listed as unscored, never as a pass or a fail, until its rubric grader exists.
// Cells nobody answered are in neither list.
const { grade: cells, unscored } = cellsToGrade(prompts, runs, (id, r) => answeredBy(id, r).length > 0);
const left: string[] = [];
let reused = 0;
for (const [p, r] of cells) {
  const saved = savedCell(p, r);
  if (saved) { results.push(saved); reused++; continue; }
  if (cost() >= budget) { left.push(`${p.id} r${r}`); continue; }
  const [c0, u0] = [cost(), unpriced()];
  try {
    await gradeCell(p, r); // one cell at a time: ~14 judge calls each, under the rate limit
  } finally {
    appendFileSync(ledger, JSON.stringify({ at: new Date().toISOString(), judge: judgeModel, cell: `${p.id} r${r}`, cost_usd: cost() - c0, unpriced: unpriced() - u0 }) + '\n');
  }
}
const all = ledgerTotals();
if (unscored.length) console.log(`unscored (needs a rubric grader): ${unscored.length} cells: ${unscored.join(', ')}`);
writeFileSync(join(runDir, 'grades-pooled.json'), JSON.stringify({ judge: judgeModel, judge_cost_usd: cost(), judge_cost_usd_all_passes: all.usd, judge_unpriced_calls: unpriced(), judge_unpriced_calls_all_passes: all.unpriced, runs, results, ...(unscored.length ? { unscored_rubric: unscored } : {}), ...(left.length ? { stopped: 'budget', cells_left: left } : {}) }, null, 1));
console.log(`graded ${results.length - reused} cells, reused ${reused} saved cells; judge cost this run ~$${cost().toFixed(2)}, all passes ~$${all.usd.toFixed(2)}` + (all.unpriced ? `; ${all.unpriced} call(s) over all passes with no price reported (not in the cost)` : ''));
if (left.length) { console.log(`budget $${budget} reached: ${left.length} cell(s) not graded. Re-run with the same command (saved cells are reused) and a --budget for the rest.`); process.exit(3); }
