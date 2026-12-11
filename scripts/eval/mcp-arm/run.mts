/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter, the MCP server and run transcripts */
/**
 * "Model + Mindy MCP connector" arm of the Claude + MCP baseline benchmark (tasks/claude-mcp-baseline-benchmark-design.md).
 * Each system answers the B-prompts with ONLY the Mindy MCP tools (https://mcp.getmindy.ai/mcp), the server's own
 * instructions as the system prompt, and the attached synthetic file pasted in the user turn, like a chat host would.
 * Usage: NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/run.mts scripts/eval/mcp-arm/systems.json <outDir> [--only B1,B4] [--systems id1,id2] [--budget 60] [--run N]
 * Writes <outDir>/<system>/<prompt>.r<N>.json in the baseline transcript shape (+ usage, cost, timing).
 *
 * Local models (Ollama, LM Studio, MLX on your own machine): give a system `base_url` (an OpenAI-compatible
 * chat-completions endpoint, e.g. http://localhost:11434/v1) and no prices. Its cost is recorded as null (unknown,
 * never $0). Outside the cloud sessions' proxy, set MINDY_MCP_API_KEY (a TEST account's Mindy key) for the Mindy tools,
 * and OPENROUTER_API_KEY only if any system still uses OpenRouter. See systems-local.json.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const [systemsPath, outDir] = process.argv.slice(2);
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg('only')?.split(',');
const pick = arg('systems')?.split(',');
const budget = Number(arg('budget') ?? 60);
const runNo = arg('run') ?? '1';
const FIX = join(dirname(new URL(import.meta.url).pathname), '../../../tests/fixtures/claude-mcp-baseline');
const MCP = 'https://mcp.getmindy.ai/mcp';
const OR = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_ROUNDS = 14, RESULT_CHARS = 24000;
// Tools that read or write the benchmark account's own saved data (company record, vault-grounded drafts, credit
// balance, market watches). They are never offered to the models: their results are account data, not benchmark
// input, and several of them write. Added 2026-12-11 after a model called get_company_profile during T7.
const ACCOUNT_TOOLS = new Set(['get_company_profile', 'save_past_performance', 'draft_proposal', 'draft_proposal_section', 'get_balance', 'list_market_schedules', 'schedule_market_search', 'update_market_schedule', 'delete_market_schedule']);

type Sys = { id: string; model: string; price_in_per_m?: number; price_out_per_m?: number; base_url?: string; extra_body?: Record<string, unknown> };
const bearer = (env: string | undefined) => `Bearer ${env ?? 'proxy-injected'}`; // in a cloud session the proxy injects the real key
const systems: Sys[] = JSON.parse(readFileSync(systemsPath, 'utf8')).systems.filter((s: Sys) => !pick || pick.includes(s.id));
const prompts = JSON.parse(readFileSync(join(FIX, 'prompts.json'), 'utf8')).prompts
  .filter((p: any) => /^B\d+$/.test(p.id) && (!only || only.includes(p.id)));
const files: Record<string, string> = { 'files/larkspur-capability-statement.txt': readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8') };

let spent = 0;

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
    const local = !!sys.base_url;
    const r = await fetch(local ? `${sys.base_url!.replace(/\/$/, '')}/chat/completions` : OR, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: local ? 'Bearer local' : bearer(process.env.OPENROUTER_API_KEY) },
      body: JSON.stringify({ model: sys.model, messages, tools, temperature: sys.extra_body?.reasoning ? undefined : 0, max_tokens: 12000, ...(local ? {} : { usage: { include: true } }), ...(sys.extra_body ?? {}) }),
      signal: AbortSignal.timeout(900_000), // local models on a laptop can be slow on long tool results
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok && j.choices?.[0]) return j;
    if (attempt === 2) throw new Error(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
    await new Promise((res) => setTimeout(res, 5000 * (attempt + 1)));
  }
}

async function runOne(sys: Sys, p: any) {
  const file = `${outDir}/${sys.id}/${p.id}.r${runNo}.json`;
  if (existsSync(file)) return;
  if (spent >= budget) { console.log(`budget reached, skip ${sys.id} ${p.id}`); return; }
  const mcp = await mcpSession();
  const tools = mcp.tools.map((t) => ({ type: 'function', function: { name: t.name, description: (t.description ?? '').slice(0, 1024), parameters: t.inputSchema ?? { type: 'object', properties: {} } } }));
  const att = (p.attachments ?? []).map((a: string) => `\n\n--- Attached file: ${a.split('/').pop()} ---\n${files[a]}`).join('');
  const messages: any[] = [
    { role: 'system', content: `You are answering a federal contracting question for a user, using the Mindy connector tools.\n\nMindy connector instructions:\n${mcp.instructions}` },
    { role: 'user', content: p.prompt + att },
  ];
  const toolCalls: any[] = [];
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
      const m = j.choices[0].message;
      messages.push({ role: 'assistant', content: m.content ?? '', ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}), ...(m.reasoning_details ? { reasoning_details: m.reasoning_details } : {}) });
      if (!m.tool_calls?.length) { answer = m.content ?? ''; break; }
      for (const tc of m.tool_calls) {
        let args: any = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* bad JSON from model */ }
        let text: string;
        if (ACCOUNT_TOOLS.has(tc.function.name)) text = 'ERROR: this tool is not available in the benchmark'; // never forwarded, even if a model names it
        else try {
          const res = await mcp.call('tools/call', { name: tc.function.name, arguments: args });
          text = res.error ? `ERROR: ${JSON.stringify(res.error)}` : (res.result?.content ?? []).map((x: any) => x.text ?? '').join('\n');
        } catch (e: any) { text = `ERROR: ${e.message}`; }
        toolCalls.push({ tool: tc.function.name, args, result_excerpt: text.slice(0, RESULT_CHARS) });
        messages.push({ role: 'tool', tool_call_id: tc.id, content: text.slice(0, RESULT_CHARS) });
      }
    }
    if (!answer) error = `no final answer after ${rounds} rounds`;
  } catch (e: any) { error = e.message; }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    id: p.id, run: Number(runNo), prompt_set_version: 1, run_date: new Date().toISOString().slice(0, 10), system: sys.id, model: sys.model,
    connector: MCP, answer, tool_calls: toolCalls, rounds, input_tokens: inTok, output_tokens: outTok, cost_usd: costKnown ? cost : null, host: sys.base_url ? 'local' : 'openrouter',
    seconds: Math.round((Date.now() - t0) / 1000), error,
  }, null, 1));
  console.log(`${sys.id} ${p.id}: ${error ? 'ERROR ' + error.slice(0, 120) : 'ok'} tools=${toolCalls.length} ${costKnown ? `$${cost.toFixed(3)}` : 'cost unknown (local)'} ${Math.round((Date.now() - t0) / 1000)}s (spent $${spent.toFixed(2)})`);
}

// Systems in parallel, prompts in order within a system.
await Promise.all(systems.map(async (s) => { for (const p of prompts) await runOne(s, p); }));
console.log(`done, spent ~$${spent.toFixed(2)}`);
