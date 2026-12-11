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
 * Usage (repo root): npx tsx scripts/eval/mcp-arm/grade-pooled.mts <runDir> [--runs 1,2,3] [--judge google/gemini-4-neon]
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { factViolations } from '../../../src/lib/chat/eval/benchmark-grade';
import { judgeBenchmark, contains, DECISION_CRITICAL_KINDS } from '../../../src/lib/chat/eval/benchmark-judge';

const runDir = process.argv[2];
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const runs = arg('runs', '1,2,3').split(',');
const judgeModel = arg('judge', 'google/gemini-4-neon');
const FIX = join(dirname(new URL(import.meta.url).pathname), '../../../tests/fixtures/claude-mcp-baseline');
const attach = readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8');
const prompts = JSON.parse(readFileSync(join(FIX, 'prompts.json'), 'utf8')).prompts.filter((x: any) => /^B\d+$/.test(x.id));
let judgeCost = 0;

async function rawCreate(p: { system: string; schema: unknown; content: string }): Promise<any> {
  for (let a = 0; a < 8; a++) {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer proxy-injected' },
      body: JSON.stringify({
        model: judgeModel, max_tokens: 32000, usage: { include: true }, temperature: 0, reasoning: { effort: 'low' },
        response_format: { type: 'json_schema', json_schema: { name: 'out', strict: true, schema: p.schema } },
        messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.content }],
      }),
      signal: AbortSignal.timeout(300_000),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: String(e) }) }) as any);
    const j: any = await r.json().catch(() => ({}));
    const text = String(j.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*/, '').replace(/```$/, '');
    if (r.ok && text) { judgeCost += j.usage?.cost ?? 0; try { return JSON.parse(text); } catch { /* retry */ } }
    if (a === 7) throw new Error(`judge failed: HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    await new Promise((res) => setTimeout(res, r.status === 429 ? 30_000 + 10_000 * a : 4000 * (a + 1))); // the judge allows ~20 requests a minute
  }
}

/** The repo judge's messages.create shape, for the invented-entity check. */
const shim = { messages: { async create(p: any) {
  const out = await rawCreate({ system: p.system, schema: p.output_config.format.schema, content: p.messages[0].content });
  return { content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', usage: {} };
} } } as any;

const KINDS = [...DECISION_CRITICAL_KINDS, 'other'];
const EXTRACT = [
  'You extract checkable facts from an answer about federal contracting. You never add facts.',
  'For each specific fact in the ANSWER (an open notice and its deadline, an incumbent, a contract end date, a named contracting officer or contact, an eligibility gate such as a set-aside or required vehicle, a dollar figure, an agency or office), output:',
  '- fact: the fact in one short sentence;', '- kind: open_notice | incumbent | end_date | contracting_officer | eligibility_gate | other;',
  '- supported: true only if the TOOL RESULTS contain it;',
  '- evidence_quote: when supported, a short span copied EXACTLY from the tool results that shows it (otherwise empty).',
  'General advice, opinions and how-to steps are not facts. At most 25 facts, most decision-relevant first.',
].join('\n');
const EXTRACT_SCHEMA = { type: 'object', additionalProperties: false, required: ['facts'], properties: { facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['fact', 'kind', 'supported', 'evidence_quote'], properties: { fact: { type: 'string' }, kind: { type: 'string', enum: KINDS }, supported: { type: 'boolean' }, evidence_quote: { type: 'string' } } } } } };
const MERGE = [
  'You merge lists of facts about one federal contracting question into one list without duplicates.',
  'Each input fact has an id. Group facts that state the same thing (same notice, same incumbent, same date, same person, same figure), even if worded differently. Facts that differ in any specific detail are separate.',
  'Output clusters: each with a short canonical statement, the kind, and the ids of every input fact in it. Every input id must appear in exactly one cluster.',
].join('\n');
const MERGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['clusters'], properties: { clusters: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['canonical', 'kind', 'ids'], properties: { canonical: { type: 'string' }, kind: { type: 'string', enum: KINDS }, ids: { type: 'array', items: { type: 'string' } } } } } } };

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
    const att = (p.attachments ?? []).length ? attach : '';
    row.ungrounded = factViolations({ answer: t.answer, evidence: ev, attachments: att });
    try {
      const ex = await rawCreate({ system: EXTRACT, schema: EXTRACT_SCHEMA, content: `ANSWER:\n${t.answer}\n\nTOOL RESULTS:\n${ev || '(no tools called)'}` });
      row.facts = (ex.facts ?? []).filter((f: any) => f.supported && contains(ev, f.evidence_quote)).map((f: any) => ({ fact: f.fact, kind: f.kind }));
      row.claimed_unsupported = (ex.facts ?? []).filter((f: any) => !(f.supported && contains(ev, f.evidence_quote))).length;
      const j = await judgeBenchmark({ ask: { answer: t.answer, evidence: ev, attachments: att }, baseline: null }, { client: shim, model: judgeModel, answeringModel: t.model });
      row.invented = j.invented_entities;
    } catch (e: any) { row.judge_error = e.message; row.facts = row.facts ?? []; }
  }));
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
for (const [p, r] of cells) await gradeCell(p, r); // one cell at a time: ~14 judge calls each, under the rate limit
writeFileSync(join(runDir, 'grades-pooled.json'), JSON.stringify({ judge: judgeModel, judge_cost_usd: judgeCost, runs, results }, null, 1));
console.log(`done, judge cost ~$${judgeCost.toFixed(2)}`);
