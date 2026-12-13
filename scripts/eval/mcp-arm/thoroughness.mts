/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter and run transcripts */
/**
 * Research thoroughness over EXISTING T7 transcripts (no new model runs). Eric 2026-12-11: research thoroughness is a
 * component of accuracy; do not reward verbosity, do not count few tool calls as efficiency unless the evidence was
 * sufficient, do not reward repetitive calls.
 *
 * Measured from the transcript (software, no judge):
 *  - calls, distinct tools, repeated calls (same tool + same arguments), empty/failed results;
 *  - follow-up linkage: share of calls after the first whose arguments reuse a specific value (id, name, code, place)
 *    that first appeared in an earlier tool result, i.e. initial results informed later research;
 *  - recovery: after an empty or failed result, did the model try again differently.
 * Judged (Gemini 4 Neon, binary/list answers, quotes checked in software):
 *  - which of the question's material dimensions (a consultant's checklist per prompt, below) the run INVESTIGATED with
 *    a tool and the answer covered from that evidence;
 *  - obvious follow-up investigations available with the Mindy tools that were not done;
 *  - recommendations in the answer, each supported by retrieved evidence or not (quote checked);
 *  - stopped prematurely: yes/no with the reason.
 * Answer length is recorded only to show it is NOT rewarded.
 * Usage (repo root): NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/thoroughness.mts <runDir> [--frozen <file>]
 * Reads every <runDir>/<system>/B<n>.r<N>.json and writes <runDir>/thoroughness.json. tool-catalog.txt is the tool list the
 * judge was shown (names and first lines of the connector's tool descriptions, read 2026-12-11).
 */
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { contains } from '../../../src/lib/chat/eval/benchmark-judge';

const runDir = process.argv[2];
const frozenPath = process.argv.indexOf('--frozen') > 0 ? process.argv[process.argv.indexOf('--frozen') + 1] : undefined; // the frozen held-out set
const frozen = frozenPath ? JSON.parse(readFileSync(frozenPath, 'utf8')) : null;
const HERE = dirname(new URL(import.meta.url).pathname);
const FIX = join(HERE, '../../../tests/fixtures/claude-mcp-baseline');
const prompts: Record<string, string> = Object.fromEntries(JSON.parse(readFileSync(join(FIX, 'prompts.json'), 'utf8')).prompts.filter((p: any) => /^B\d+$/.test(p.id)).map((p: any) => [p.id, p.prompt]));
for (const q of frozen?.held_out_questions ?? []) prompts[q.id] = q.prompt;
const catalog = readFileSync(join(HERE, 'tool-catalog.txt'), 'utf8');
// Same judge as grade-pooled.mts (Gemini 4 Hydrogen by default since 2026-12-13); --judge overrides. Recorded in the output.
const judgeModel = (() => { const i = process.argv.indexOf('--judge'); return i > 0 ? process.argv[i + 1] : 'google/gemini-4-hydrogen'; })();
let judgeCost = 0;

/** A consultant's material dimensions per prompt, written before scoring. */
const DIMENSIONS: Record<string, string[]> = {
  B1: ['what the company does and its codes, from the file', 'open opportunities matching the company now', 'contracts coming up for recompete and their incumbents', 'which agencies or offices buy this work and how much', 'competitors or incumbents in this market', 'set-aside or eligibility fit for the company'],
  B2: ['specific upcoming events near Fayetteville with dates', 'whether Army buyers or Fort Bragg offices attend or host them', 'registration or how to attend', 'the Army buying offices in the area worth meeting'],
  B3: ['which event is next, with its date and place', 'who to meet: named small business office or buyer contacts', 'what those buyers are buying now (open notices or recompetes near Fort Bragg)', 'what to bring, tailored to the company file', 'what to say, tied to the buyers\' current needs'],
  B4: ['open notices for facilities maintenance in North Carolina', 'contracts coming up for recompete and their incumbents', 'measured competition (offers received, number of bidders or incumbent concentration)', 'set-aside status of the work', 'which agencies or locations, with contract sizes'],
  B5: ['the company facts from the file', 'verification of the company\'s registration or codes', 'fit to Army facilities buying (codes or contract types Army facilities buyers use)', 'past performance stated as written in the file', 'tailoring to what Army facilities buyers need now'],
  B6: ['the statutory SDVOSB goal, correct for the fiscal year', 'how agencies actually perform against it', 'open SDVOSB set-aside opportunities near Fort Bragg', 'recompetes or incumbents near Fort Bragg', 'who to contact (small business office) and first steps such as certification'],
  B7: ['the right office and a named contact at Fort Bragg', 'what that office buys now, to reference', 'the company\'s fit from the file', 'a short, specific ask'],
};

if (frozen) Object.assign(DIMENSIONS, frozen.grader_dimensions_held_out); // written before any harness code

const SCHEMA = { type: 'object', additionalProperties: false, required: ['dimensions', 'missed_followups', 'recommendations', 'stopped_prematurely', 'stopped_reason'], properties: {
  dimensions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['index', 'investigated', 'evidence_quote'], properties: { index: { type: 'integer' }, investigated: { type: 'boolean' }, evidence_quote: { type: 'string' } } } },
  missed_followups: { type: 'array', items: { type: 'string' } },
  recommendations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'supported', 'evidence_quote'], properties: { text: { type: 'string' }, supported: { type: 'boolean' }, evidence_quote: { type: 'string' } } } },
  stopped_prematurely: { type: 'boolean' }, stopped_reason: { type: 'string' },
} };
const RUBRIC = [
  'You review how thoroughly an AI assistant RESEARCHED a federal contracting question before answering, like a senior government-contracting consultant reviewing a junior analyst. Judge the research, not the writing. Length is not thoroughness.',
  'You get the QUESTION, the MATERIAL DIMENSIONS a consultant would investigate, the AVAILABLE TOOLS, the TOOL CALLS with their RESULTS in order, and the ANSWER.',
  '1. dimensions: for each material dimension (by index), investigated = true only if a tool call in the log gathered evidence for it AND the answer uses that evidence. evidence_quote = a short span copied EXACTLY from the tool results that shows it (empty if false). A dimension answered from general knowledge with no tool evidence is false.',
  '2. missed_followups: obvious follow-up investigations an experienced consultant would have run with the AVAILABLE TOOLS given what the results showed (e.g. a named incumbent never looked up, an empty search never retried more broadly, a named office never searched for contacts). Only ones the tools could do. At most 5, most important first. Do not list repeats of calls already made.',
  '3. recommendations: each recommendation or "where to start" claim in the answer; supported = true only if the tool results back it; evidence_quote copied EXACTLY from the tool results when supported. At most 8.',
  '4. stopped_prematurely: true if the assistant stopped researching while material dimensions were still uninvestigated that the tools could have covered, or answered strategically after one thin or empty result. stopped_reason: one sentence.',
].join('\n');

async function judge(content: string): Promise<any> {
  for (let a = 0; a < 8; a++) {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENROUTER_API_KEY ?? 'proxy-injected'}` }, // in a cloud session the proxy injects the real key
      body: JSON.stringify({ model: judgeModel, max_tokens: 32000, temperature: 0, usage: { include: true }, reasoning: { effort: 'low' },
        response_format: { type: 'json_schema', json_schema: { name: 'out', strict: true, schema: SCHEMA } },
        messages: [{ role: 'system', content: RUBRIC }, { role: 'user', content }] }),
      signal: AbortSignal.timeout(300_000),
    }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: String(e) }) }) as any);
    const j: any = await r.json().catch(() => ({}));
    const text = String(j.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*/, '').replace(/```$/, '');
    if (r.ok && text) { judgeCost += j.usage?.cost ?? 0; try { return JSON.parse(text); } catch { /* retry */ } }
    if (a === 7) throw new Error(`judge failed: HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, r.status === 429 ? 30_000 + 10_000 * a : 4000 * (a + 1)));
  }
}

/** Specific values in a tool result: ids, codes, capitalized multi-word names, emails. */
function specifics(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b[A-Z0-9]{2,}[A-Z0-9-]{4,}\b|\b\d{6}\b|[\w.+-]+@[\w-]+\.[\w.]+|\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,4}\b/g)) {
    const v = m[0].trim(); if (v.length >= 6) out.add(v.toLowerCase());
  }
  return out;
}

function measure(t: any) {
  const calls = t.tool_calls as Array<{ tool: string; args: any; result_excerpt: string }>;
  const sig = calls.map((c) => `${c.tool}|${JSON.stringify(c.args)}`);
  const repeated = sig.length - new Set(sig).size;
  const emptyRe = /^ERROR|"count"\s*:\s*0\b|"total"\s*:\s*0\b|no (?:results|matches|records) found|returned 0|"results"\s*:\s*\[\]/i;
  const empty = calls.map((c) => emptyRe.test(c.result_excerpt.slice(0, 4000)));
  let linked = 0;
  const seen = new Set<string>();
  calls.forEach((c, i) => {
    if (i > 0) { const a = JSON.stringify(c.args).toLowerCase(); if ([...seen].some((v) => a.includes(v))) linked++; }
    for (const v of specifics(c.result_excerpt.slice(0, 20000))) seen.add(v);
  });
  let recovered = 0, emptyCount = 0;
  empty.forEach((e, i) => { if (e) { emptyCount++; if (i + 1 < calls.length && sig[i + 1] !== sig[i]) recovered++; } });
  return { calls: calls.length, distinct_tools: new Set(calls.map((c) => c.tool)).size, repeated_calls: repeated, empty_results: emptyCount, recovered_after_empty: recovered, followup_linked_calls: linked, followup_possible: Math.max(0, calls.length - 1) };
}

const systems = readdirSync(runDir).filter((d) => statSync(join(runDir, d)).isDirectory());
const rows: any[] = [];
const jobs: Array<() => Promise<void>> = [];
for (const s of systems) for (const f of readdirSync(join(runDir, s)).filter((x) => /^[A-Z]\d+\.r\d+\.json$/.test(x))) {
  jobs.push(async () => {
    const t = JSON.parse(readFileSync(join(runDir, s, f), 'utf8'));
    const pid = t.id;
    const row: any = { system: s, prompt: pid, run: t.run, words: (t.answer || '').split(/\s+/).filter(Boolean).length, ...measure(t) };
    if (t.error || !t.answer) { row.failed = true; rows.push(row); return; }
    const ev = t.tool_calls.map((c: any, i: number) => `--- CALL ${i + 1}: ${c.tool} ${JSON.stringify(c.args)}\n${c.result_excerpt.slice(0, 12000)}`).join('\n\n') || '(no tool calls)';
    const dims = DIMENSIONS[pid];
    try {
      const j = await judge(`QUESTION:\n${prompts[pid]}\n\nMATERIAL DIMENSIONS:\n${dims.map((d, i) => `${i}. ${d}`).join('\n')}\n\nAVAILABLE TOOLS:\n${catalog}\n\nTOOL CALLS AND RESULTS:\n${ev}\n\nANSWER:\n${t.answer}`);
      const evAll = t.tool_calls.map((c: any) => c.result_excerpt).join('\n');
      row.dimensions_total = dims.length;
      row.dimensions_investigated = (j.dimensions ?? []).filter((d: any) => d.investigated && dims[d.index] && contains(evAll, d.evidence_quote)).length;
      row.missed_followups = (j.missed_followups ?? []).slice(0, 5);
      const recs = j.recommendations ?? [];
      row.recommendations = recs.length;
      row.recommendations_supported = recs.filter((r: any) => r.supported && contains(evAll, r.evidence_quote)).length;
      row.stopped_prematurely = !!j.stopped_prematurely; row.stopped_reason = j.stopped_reason;
    } catch (e: any) { row.judge_error = e.message; }
    rows.push(row);
  });
}
for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((f) => f()));
writeFileSync(join(runDir, 'thoroughness.json'), JSON.stringify({ judge: judgeModel, judge_cost_usd: judgeCost, dimensions: DIMENSIONS, rows }, null, 1));
console.log(`done ${rows.length}, judge cost ~$${judgeCost.toFixed(2)}`);
