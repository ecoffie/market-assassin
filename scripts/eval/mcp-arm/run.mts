/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter, the MCP server and run transcripts */
/**
 * "Model + Mindy MCP connector" arm of the Claude + MCP baseline benchmark (tasks/claude-mcp-baseline-benchmark-design.md).
 * Each system answers the B-prompts with ONLY the Mindy MCP tools (https://mcp.getmindy.ai/mcp), the server's own
 * instructions as the system prompt, and the attached synthetic file pasted in the user turn, like a chat host would.
 * Usage: NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/run.mts scripts/eval/mcp-arm/systems.json <outDir> [--only B1,B4] [--systems id1,id2] [--budget 60] [--run N] [--arm natural|depth|harness] [--prompts <file>]
 * Writes <outDir>/<system>/<prompt>.r<N>.json in the baseline transcript shape (+ usage, cost, timing). For the depth
 * and harness arms the folder is <system>+<arm>.
 *
 * Local models (Ollama, LM Studio, MLX on your own machine): give a system `base_url` (an OpenAI-compatible
 * chat-completions endpoint, e.g. http://localhost:11434/v1) and no prices. Its cost is recorded as null (unknown,
 * never $0). Outside the cloud sessions' proxy, set MINDY_MCP_API_KEY (a TEST account's Mindy key) for the Mindy tools,
 * and OPENROUTER_API_KEY only if any system still uses OpenRouter. See systems-local.json.
 * A provider's own OpenAI-compatible endpoint (e.g. Amazon Bedrock) is a `base_url` too: give prices so the cost is
 * computed from token counts, and `host` to label it. The placeholder key is replaced by the session proxy.
 *
 * Arms (harness pilot, Eric 2026-12-11; logic in harness-pilot.mts; evaluation only, no product code):
 *   natural  the model with the connector instructions only (the T7 runs);
 *   depth    + a consultant research method in the prompt;
 *   harness  + Mindy's minimum evidence requirements for the question type, checked in code before an answer is
 *            accepted (at most 2 continuations, never for a confirmed zero), a status section, one claim-check rewrite.
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { alreadySpent } from '../../../src/lib/evals/pooled-grading';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { DEPTH_METHOD, requirementsFor, evidenceStatus, continuation, statusSection } from './harness-pilot.mjs';
import { requirementsForV2, promptRequirementsV2, statusV2, continuationV2, finalStepV2, claimFixV2 } from './harness-v2.mjs';
import { factViolations } from '../../../src/lib/chat/eval/benchmark-grade';

const [systemsPath, outDir] = process.argv.slice(2);
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg('only')?.split(',');
const pick = arg('systems')?.split(',');
const budget = Number(arg('budget') ?? 60);
const runNo = arg('run') ?? '1';
const arm = (arg('arm') ?? 'natural') as 'natural' | 'depth' | 'harness' | 'harness2';
const FIX = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const MCP = 'https://mcp.getmindy.ai/mcp';
const OR = 'https://openrouter.ai/api/v1/chat/completions';
// Every arm gets the same 20 rounds. The archived T7 natural runs were made with 14 and the pilot's depth and harness
// arms with 20; no Luna, Haiku or Opus answer in any arm went past 7 rounds, so the limit did not shape the pilot
// comparison (only Nemotron 3 Ultra on B3 ever reached 14).
const MAX_ROUNDS = 20, RESULT_CHARS = 24000;
const MAX_CONTINUATIONS = 2;
// Tools that read or write the benchmark account's own saved data (company record, vault-grounded drafts, credit
// balance, market watches). They are never offered to the models: their results are account data, not benchmark
// input, and several of them write. Added 2026-12-11 after a model called get_company_profile during T7.
const ACCOUNT_TOOLS = new Set(['get_company_profile', 'save_past_performance', 'draft_proposal', 'draft_proposal_section', 'get_balance', 'list_market_schedules', 'schedule_market_search', 'update_market_schedule', 'delete_market_schedule']);

type Sys = { id: string; model: string; price_in_per_m?: number; price_out_per_m?: number; base_url?: string; host?: string; extra_body?: Record<string, unknown> };
const bearer = (env: string | undefined) => `Bearer ${env ?? 'proxy-injected'}`; // in a cloud session the proxy injects the real key
const systems: Sys[] = JSON.parse(readFileSync(systemsPath, 'utf8')).systems.filter((s: Sys) => !pick || pick.includes(s.id));
/** Prompts: the B-prompt fixture, or with --prompts a file holding `held_out_questions` (the frozen set) or `prompts`. */
function loadPrompts(path: string | undefined, fixtureDir: string): any[] {
  if (!path) return JSON.parse(readFileSync(join(fixtureDir, 'prompts.json'), 'utf8')).prompts.filter((p: any) => /^B\d+$/.test(p.id));
  const j = JSON.parse(readFileSync(path, 'utf8'));
  return j.held_out_questions ?? j.prompts ?? [];
}
const prompts = loadPrompts(arg('prompts'), FIX).filter((p: any) => !only || only.includes(p.id));
const files: Record<string, string> = { 'files/larkspur-capability-statement.txt': readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8') };

// --budget covers the whole run N: a re-run that resumes it starts from what the transcripts already written cost.
const sysDirOf = (s: Sys) => (arm === 'natural' ? s.id : `${s.id}+${arm}`);
// Every transcript of this run N in an arm's folder, whatever --only selects now: the budget is the run's, not the selection's.
function savedRunFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(`.r${runNo}.json`)).map((f) => join(dir, f));
}
// An unreadable saved transcript (for example a run stopped mid-write) is asked again later; its cost is unknown, never 0.
function readSavedCost(f: string): { cost_usd?: number | null } {
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return { cost_usd: null }; }
}
const prior = alreadySpent(systems.flatMap((s) => savedRunFiles(join(outDir, sysDirOf(s)))).map(readSavedCost));
let spent = prior.usd;
if (prior.usd || prior.unpriced) console.log(`resuming run ${runNo}: $${prior.usd.toFixed(2)} already spent${prior.unpriced ? `, ${prior.unpriced} answer(s) with no price (not counted)` : ''}`);

async function mcpSession() {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: bearer(process.env.MINDY_MCP_API_KEY) };
  const r = await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mindy-bench', version: '1' } } }) });
  const init = parseRpc(await r.text());
  const hs: Record<string, string> = { ...h }; // the server is stateless: no session id
  let id = 2;
  const call = async (method: string, params: unknown) => {
    const res = await fetch(MCP, { method: 'POST', headers: hs, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }), signal: AbortSignal.timeout(240_000) });
    return parseRpc(await res.text());
  };
  const tl = await call('tools/list', {});
  if (!tl.result) throw new Error(`tools/list failed: ${JSON.stringify(tl).slice(0, 300)}`);
  const tools = (tl.result.tools as Array<{ name: string; description?: string; inputSchema: unknown }>).filter((t) => !ACCOUNT_TOOLS.has(t.name));
  return { instructions: String(init.result?.instructions ?? ''), tools, call };
}

function parseRpc(text: string): any {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t);
  const datas = t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
  for (let i = datas.length - 1; i >= 0; i--) { try { const j = JSON.parse(datas[i]); if (j.result || j.error) return j; } catch { /* keep looking */ } }
  throw new Error(`unparseable MCP response: ${t.slice(0, 200)}`);
}

async function chat(sys: Sys, messages: any[], tools: any[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const direct = !!sys.base_url; // a local model, or a provider's own OpenAI-compatible endpoint
    const r = await fetch(direct ? `${sys.base_url!.replace(/\/$/, '')}/chat/completions` : OR, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: direct ? 'Bearer local' : bearer(process.env.OPENROUTER_API_KEY) },
      body: JSON.stringify({ model: sys.model, messages, tools, temperature: sys.extra_body?.reasoning || sys.extra_body?.reasoning_effort ? undefined : 0, max_tokens: 12000, ...(direct ? {} : { usage: { include: true } }), ...(sys.extra_body ?? {}) }),
      signal: AbortSignal.timeout(900_000), // local models on a laptop can be slow on long tool results
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok && j.choices?.[0]) return j;
    if (attempt === 2) throw new Error(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
    await new Promise((res) => setTimeout(res, 5000 * (attempt + 1)));
  }
}

/** Some hosts (Bedrock's OpenAI-compatible endpoint) return the model's reasoning inline; it is not part of the answer. */
const stripReasoning = (text: string) => text.replace(/<reasoning>[\s\S]*?<\/reasoning>/g, '').trim();

async function runOne(sys: Sys, p: any) {
  const sysDir = sysDirOf(sys);
  const file = `${outDir}/${sysDir}/${p.id}.r${runNo}.json`;
  if (existsSync(file)) return;
  if (spent >= budget) { console.log(`budget reached, skip ${sysDir} ${p.id}`); return; }
  const mcp = await mcpSession();
  const tools = mcp.tools.map((t) => ({ type: 'function', function: { name: t.name, description: (t.description ?? '').slice(0, 1024), parameters: t.inputSchema ?? { type: 'object', properties: {} } } }));
  const att = (p.attachments ?? []).map((a: string) => `\n\n--- Attached file: ${a.split('/').pop()} ---\n${files[a]}`).join('');
  const reqs = requirementsFor(p.prompt);
  const reqs2 = requirementsForV2(p.prompt); // harness2 only (harness-v2.mts)
  const harnessLog: any[] = [];
  let continuations = 0, finalised = false;
  const messages: any[] = [
    { role: 'system', content: `You are answering a federal contracting question for a user, using the Mindy connector tools.\n\nMindy connector instructions:\n${mcp.instructions}`
      + (arm !== 'natural' ? `\n\nResearch method:\n${DEPTH_METHOD}` : '')
      + (arm === 'harness' ? `\n\nMindy's minimum evidence requirements for this question (you may add dimensions, but these cannot be dropped):\n${reqs.requirements.map((r) => `- ${r.need}`).join('\n')}` : '')
      + (arm === 'harness2' ? `\n\n${promptRequirementsV2(reqs2.requirements)}` : '') },
    { role: 'user', content: p.prompt + att },
  ];
  const toolCalls: any[] = [];
  const providers = new Set<string>(); // the host OpenRouter actually used for each call (pinning check)
  let argParseErrors = 0;
  let costKnown = true, cost = 0, inTok = 0, outTok = 0, answer = '', rounds = 0, error: string | null = null;
  const t0 = Date.now();
  try {
    for (; rounds < MAX_ROUNDS; rounds++) {
      const j = await chat(sys, messages, tools);
      const u = j.usage ?? {};
      inTok += u.prompt_tokens ?? 0; outTok += u.completion_tokens ?? 0;
      // A local model or an unpriced system has an unknown cost: null, never $0.
      const c = typeof u.cost === 'number' ? u.cost
        : sys.price_in_per_m != null && sys.price_out_per_m != null ? ((u.prompt_tokens ?? 0) * sys.price_in_per_m + (u.completion_tokens ?? 0) * sys.price_out_per_m) / 1e6 : null;
      if (c === null) costKnown = false; else { cost += c; spent += c; }
      if (j.provider) providers.add(String(j.provider));
      const m = j.choices[0].message;
      messages.push({ role: 'assistant', content: m.content ?? '', ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}), ...(m.reasoning_details ? { reasoning_details: m.reasoning_details } : {}) });
      if (!m.tool_calls?.length) {
        answer = stripReasoning(m.content ?? '');
        if (arm === 'harness2') {
          // Version 2: continue only for an uninvestigated CORE requirement, and always carry the draft forward.
          const st = statusV2(reqs2.requirements, toolCalls);
          const more = continuations < MAX_CONTINUATIONS ? continuationV2(st, answer) : null;
          harnessLog.push({ round: rounds, statuses: st.map((x) => ({ id: x.id, core: x.core, status: x.status })), continued: !!more });
          if (more) { continuations++; messages.push({ role: 'user', content: more }); continue; }
          const allConfirmed = st.every((x) => x.status === 'confirmed');
          if (!finalised && (continuations > 0 || !allConfirmed)) { finalised = true; messages.push({ role: 'user', content: finalStepV2(st, answer) }); continue; }
          const v = factViolations({ answer, evidence: toolCalls.map((c) => c.result_excerpt).join('\n'), attachments: (p.attachments ?? []).map((a: string) => files[a]).join('\n') });
          harnessLog.push({ claim_check: v.slice(0, 20) });
          if (v.length && !harnessLog.some((h) => h.rewrite)) { harnessLog.push({ rewrite: true }); messages.push({ role: 'user', content: claimFixV2(v) }); continue; }
          break;
        }
        if (arm !== 'harness') break;
        // Harness: Mindy checks the evidence in code before accepting the answer.
        const st = evidenceStatus(reqs.requirements, toolCalls);
        const more = continuations < MAX_CONTINUATIONS ? continuation(st) : null;
        harnessLog.push({ round: rounds, statuses: st.map((x) => ({ id: x.id, status: x.status })), continued: !!more });
        if (more) { continuations++; messages.push({ role: 'user', content: more }); continue; }
        if (!finalised) { finalised = true; messages.push({ role: 'user', content: `${statusSection(st)}\n\nNow write the final answer.` }); continue; }
        // One claim check: figures, dates and contacts the tool evidence does not contain.
        const v = factViolations({ answer, evidence: toolCalls.map((c) => c.result_excerpt).join('\n'), attachments: (p.attachments ?? []).map((a: string) => files[a]).join('\n') });
        harnessLog.push({ claim_check: v.slice(0, 20) });
        if (v.length && !harnessLog.some((h) => h.rewrite)) {
          harnessLog.push({ rewrite: true });
          messages.push({ role: 'user', content: `Mindy claim check: these figures, dates or contacts are not in the tool evidence: ${v.slice(0, 12).join('; ')}. Remove them or replace them with values from the tool results, keep everything else, and return the full corrected answer.` });
          continue;
        }
        break;
      }
      for (const tc of m.tool_calls) {
        let args: any = {};
        let argError = false;
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch { argError = true; argParseErrors++; } // malformed tool arguments from the model
        let text: string;
        if (ACCOUNT_TOOLS.has(tc.function.name)) text = 'ERROR: this tool is not available in the benchmark'; // never forwarded, even if a model names it
        else try {
          const res = await mcp.call('tools/call', { name: tc.function.name, arguments: args });
          text = res.error ? `ERROR: ${JSON.stringify(res.error)}` : (res.result?.content ?? []).map((x: any) => x.text ?? '').join('\n');
        } catch (e: any) { text = `ERROR: ${e.message}`; }
        toolCalls.push({ tool: tc.function.name, args, ...(argError ? { args_parse_error: true } : {}), tool_error: text.startsWith('ERROR'), result_excerpt: text.slice(0, RESULT_CHARS) });
        messages.push({ role: 'tool', tool_call_id: tc.id, content: text.slice(0, RESULT_CHARS) });
      }
    }
    if (!answer) error = `no final answer after ${rounds} rounds`;
  } catch (e: any) { error = e.message; }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    id: p.id, run: Number(runNo), arm, question_type: arm === 'harness2' ? reqs2.type : reqs.type, harness: harnessLog, prompt_set_version: 1, run_date: new Date().toISOString().slice(0, 10), system: sysDir, model: sys.model,
    connector: MCP, answer, tool_calls: toolCalls, rounds, served_by: [...providers], arg_parse_errors: argParseErrors, tool_errors: toolCalls.filter((t) => t.tool_error).length,
    input_tokens: inTok, output_tokens: outTok, cost_usd: costKnown ? cost : null, host: sys.host ?? (sys.base_url ? 'local' : 'openrouter'),
    seconds: Math.round((Date.now() - t0) / 1000), error,
  }, null, 1));
  console.log(`${sysDir} ${p.id}: ${error ? 'ERROR ' + error.slice(0, 120) : 'ok'} tools=${toolCalls.length} ${costKnown ? `$${cost.toFixed(3)}` : 'cost unknown (local)'} ${Math.round((Date.now() - t0) / 1000)}s (spent $${spent.toFixed(2)})`);
}

// Systems in parallel, prompts in order within a system.
await Promise.all(systems.map(async (s) => { for (const p of prompts) await runOne(s, p); }));
console.log(`done, spent ~$${spent.toFixed(2)}`);
