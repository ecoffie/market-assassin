/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter and run transcripts */
/**
 * Adds systems to an existing pooled grade without re-grading the systems already in it.
 * Usage (repo root): NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/grade-add.mts <baseGrades.json> <runDir> --systems a,b [--runs 1,2,3] [--only B1,B4] [--prompts <file>] [--out <file>]
 *
 * Per prompt and run:
 *  1. Each NEW answer gets the same per-answer grading as grade-pooled.mts: grounded facts with the quote checked in
 *     software, ungrounded figures and contacts, invented entities.
 *  2. One merge call (the same merge prompt) groups the new facts with the base pool's cluster statements. A new fact
 *     grouped with a base cluster covers that cluster (the first one, if the judge groups it with several). New facts
 *     grouped with no base cluster form new clusters, which enlarge the pool for every system.
 *  3. Systems already in the base keep the clusters they covered; only the pool size changes for them.
 * The base file is not modified. The result (base systems and added systems on the enlarged pool) is written to --out,
 * default <runDir>/grades-pooled-added.json.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { factViolations } from '../../../src/lib/chat/eval/benchmark-grade';
import { judgeBenchmark, contains, DECISION_CRITICAL_KINDS } from '../../../src/lib/chat/eval/benchmark-judge';
import { makeJudge, EXTRACT, EXTRACT_SCHEMA, MERGE, MERGE_SCHEMA } from './grade-lib.mjs';

type Cluster = { canonical: string; kind: string; members: string[] };

const [basePath, runDir] = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const add = (arg('systems') ?? '').split(',').filter(Boolean);
if (!basePath || !runDir || !add.length) { console.error('usage: grade-add.mts <baseGrades.json> <runDir> --systems a,b [--runs 1,2,3] [--out <file>]'); process.exit(1); }
const base = JSON.parse(readFileSync(basePath, 'utf8'));
const runs = (arg('runs') ?? base.runs.join(',')).split(',');
const judgeModel = arg('judge', base.judge)!;
const out = arg('out', join(runDir, 'grades-pooled-added.json'))!;
const FIX = join(dirname(new URL(import.meta.url).pathname), '../../../tests/fixtures/claude-mcp-baseline');
const attach = readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8');
const only = arg('only')?.split(',');
/** Prompts: the B-prompt fixture, or with --prompts a file holding `held_out_questions` (the frozen set) or `prompts`. */
function loadPrompts(path: string | undefined, fixtureDir: string): any[] {
  if (!path) return JSON.parse(readFileSync(join(fixtureDir, 'prompts.json'), 'utf8')).prompts.filter((p: any) => /^B\d+$/.test(p.id));
  const j = JSON.parse(readFileSync(path, 'utf8'));
  return j.held_out_questions ?? j.prompts ?? [];
}
const prompts = loadPrompts(arg('prompts'), FIX).filter((x: any) => !only || only.includes(x.id));
const { rawCreate, shim, cost } = makeJudge(judgeModel);
const evidenceOf = (t: any) => t.tool_calls.map((c: any) => `[${c.tool}] ${c.result_excerpt}`).join('\n\n');
const isCritical = (kind: string) => DECISION_CRITICAL_KINDS.has(kind as any);
const results: any[] = [];

async function addCell(p: any, run: string) {
  const cell = base.results.find((r: any) => r.prompt === p.id && String(r.run) === String(run));
  if (!cell) { console.log(`${p.id} r${run}: not in the base grade, skipped`); return; }
  const per: Record<string, any> = {};
  await Promise.all(add.map(async (s) => {
    const f = join(runDir, s, `${p.id}.r${run}.json`);
    if (!existsSync(f)) return;
    const t = JSON.parse(readFileSync(f, 'utf8'));
    const row: any = { system: s, cost_usd: t.cost_usd, seconds: t.seconds, tools: t.tool_calls.length, words: (t.answer || '').split(/\s+/).filter(Boolean).length };
    per[s] = row;
    row.facts = [];
    if (t.error || !t.answer) { row.failed = t.error || 'no answer'; return; }
    const ev = evidenceOf(t);
    const att = (p.attachments ?? []).length ? attach : '';
    row.ungrounded = factViolations({ answer: t.answer, evidence: ev, attachments: att });
    try {
      const ex = await rawCreate({ system: EXTRACT, schema: EXTRACT_SCHEMA, content: `ANSWER:\n${t.answer}\n\nTOOL RESULTS:\n${ev || '(no tools called)'}` });
      row.facts = (ex.facts ?? []).filter((x: any) => x.supported && contains(ev, x.evidence_quote)).map((x: any) => ({ fact: x.fact, kind: x.kind }));
      row.claimed_unsupported = (ex.facts ?? []).filter((x: any) => !(x.supported && contains(ev, x.evidence_quote))).length;
      const j = await judgeBenchmark({ ask: { answer: t.answer, evidence: ev, attachments: att }, baseline: null }, { client: shim, model: judgeModel, answeringModel: t.model });
      row.invented = j.invented_entities;
    } catch (e: any) { row.judge_error = e.message; }
  }));

  const baseClusters: Cluster[] = cell.clusters;
  const ids: Record<string, { s: string; kind: string; fact: string }> = {};
  const lines: string[] = baseClusters.map((c, k) => `base#${k} | ${c.kind} | ${c.canonical}`);
  for (const s of Object.keys(per)) per[s].facts.forEach((x: any, i: number) => { const id = `${s}#${i}`; ids[id] = { s, kind: x.kind, fact: x.fact }; lines.push(`${id} | ${x.kind} | ${x.fact}`); });
  const coveredBase: Record<string, Set<number>> = Object.fromEntries(Object.keys(per).map((s) => [s, new Set<number>()]));
  const newClusters: Cluster[] = [];
  const extraMembers: Record<number, string[]> = {};
  if (Object.keys(ids).length) {
    const m = await rawCreate({ system: MERGE, schema: MERGE_SCHEMA, content: lines.join('\n') });
    const used = new Set<string>();
    for (const c of m.clusters ?? []) {
      const all: string[] = (c.ids ?? []).filter((id: string) => !used.has(id));
      all.forEach((id) => used.add(id));
      const baseIdx = all.filter((id) => /^base#\d+$/.test(id)).map((id) => Number(id.slice(5))).filter((k) => baseClusters[k]);
      const fresh = all.filter((id) => ids[id]);
      if (!fresh.length) continue;
      if (baseIdx.length) {
        const k = baseIdx[0]; // one base cluster per fact, as in the base grade
        for (const id of fresh) { coveredBase[ids[id].s].add(k); (extraMembers[k] ??= []).push(id); }
      } else newClusters.push({ canonical: c.canonical, kind: c.kind, members: fresh });
    }
    for (const id of Object.keys(ids)) if (!used.has(id)) newClusters.push({ canonical: ids[id].fact, kind: ids[id].kind, members: [id] }); // never drop a fact
  }

  const pool = baseClusters.length + newClusters.length;
  const poolCritical = baseClusters.filter((c) => isCritical(c.kind)).length + newClusters.filter((c) => isCritical(c.kind)).length;
  const systems: Record<string, any> = {};
  for (const [s, r] of Object.entries<any>(cell.systems)) systems[s] = { ...r, pool, pool_critical: poolCritical };
  for (const s of Object.keys(per)) {
    const mine = newClusters.filter((c) => c.members.some((id) => ids[id].s === s));
    const row = per[s];
    delete row.facts;
    systems[s] = { ...row, added: true, pool, covered: coveredBase[s].size + mine.length, pool_critical: poolCritical,
      covered_critical: [...coveredBase[s]].filter((k) => isCritical(baseClusters[k].kind)).length + mine.filter((c) => isCritical(c.kind)).length };
  }
  const clusters = [...baseClusters.map((c, k) => ({ ...c, members: [...c.members, ...(extraMembers[k] ?? [])] })), ...newClusters];
  // A base cell graded with one arm has no coverage (grade-pooled leaves it null): now that there is a pool, count it
  // from the clusters that hold that system's facts.
  for (const [sys, r] of Object.entries<any>(cell.systems)) if (r.covered == null && !r.failed) {
    const has = (c: Cluster) => c.members.some((id) => id.startsWith(`${sys}#`));
    systems[sys] = { ...systems[sys], covered: clusters.filter(has).length, covered_critical: clusters.filter((c) => has(c) && isCritical(c.kind)).length };
  }
  results.push({ prompt: p.id, run, clusters, systems, new_clusters: newClusters.length });
  console.log(`${p.id} r${run}: pool ${baseClusters.length} + ${newClusters.length} new ` + Object.keys(per).map((s) => `${s}=${systems[s].covered}`).join(' '));
}

for (const r of runs) for (const p of prompts) await addCell(p, r); // one cell at a time, under the judge's rate limit
writeFileSync(out, JSON.stringify({ judge: judgeModel, base: basePath, base_judge_cost_usd: base.judge_cost_usd, added: add, judge_cost_usd_added: cost(), runs, results }, null, 1));
console.log(`done, judge cost for the added systems ~$${cost().toFixed(2)}`);
