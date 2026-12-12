/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from OpenRouter and the MCP server */
/**
 * Per-tool routing test (plan "Putting the Mindy Model Benchmarks to work", A8 test B; session user 2026-12-11:
 * "the open models should take a look at every MCP tool job 1 by 1").
 *
 * For each request in tool-routing-cases.json, the model gets the Mindy connector's instructions and the tools offered
 * to outside hosts (the same list and exclusions as run.mts), and ONE turn. Graded in code, no judge:
 *   - tool_right: its FIRST tool call is one of the case's `expect` tools;
 *   - args_valid: that call's arguments parse as JSON and pass the tool's input schema (required keys present, top-level
 *     types and enums respected);
 *   - pass = tool_right AND args_valid. No tool call at all is a fail ("answered without a tool").
 * The tool is never executed: this measures choosing and filling, not the data behind it.
 *
 * Usage (repo root): NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/tool-routing.mts scripts/eval/mcp-arm/systems-routing.json <outDir> [--systems a,b] [--only R01,R02] [--budget 10]
 * Writes <outDir>/<system>.json (per-case rows) and <outDir>/summary.json (per model and per tool).
 */
import { assertAllowedSystems } from './model-guard.mjs';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

const [systemsPath, outDir] = process.argv.slice(2);
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const pick = arg('systems')?.split(',');
const only = arg('only')?.split(',');
const budget = Number(arg('budget') ?? 10);
const HERE = dirname(new URL(import.meta.url).pathname);
const MCP = 'https://mcp.getmindy.ai/mcp';
const OR = 'https://openrouter.ai/api/v1/chat/completions';
const bearer = (env: string | undefined) => `Bearer ${env ?? 'proxy-injected'}`; // in a cloud session the proxy injects the real key
// Same exclusion as run.mts: tools that read or write the account's own saved data are never offered.
const ACCOUNT_TOOLS = new Set(['get_company_profile', 'save_past_performance', 'draft_proposal', 'draft_proposal_section', 'get_balance', 'list_market_schedules', 'schedule_market_search', 'update_market_schedule', 'delete_market_schedule']);

type Sys = { id: string; model: string; extra_body?: Record<string, unknown> };
type Case = { id: string; prompt: string; expect: string[] };
const systems: Sys[] = JSON.parse(readFileSync(systemsPath, 'utf8')).systems.filter((s: Sys) => !pick || pick.includes(s.id));
assertAllowedSystems(systems);
const cases: Case[] = JSON.parse(readFileSync(join(HERE, 'tool-routing-cases.json'), 'utf8')).cases.filter((c: Case) => !only || only.includes(c.id));
let spent = 0;

function parseRpc(text: string): any {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t);
  const datas = t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
  for (let i = datas.length - 1; i >= 0; i--) { try { const j = JSON.parse(datas[i]); if (j.result || j.error) return j; } catch { /* keep looking */ } }
  throw new Error(`unparseable MCP response: ${t.slice(0, 200)}`);
}

async function connector() {
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: bearer(process.env.MINDY_MCP_API_KEY) };
  const init = parseRpc(await (await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mindy-bench', version: '1' } } }) })).text());
  const tl = parseRpc(await (await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) })).text());
  const tools = (tl.result.tools as Array<{ name: string; description?: string; inputSchema: any }>).filter((t) => !ACCOUNT_TOOLS.has(t.name));
  return { instructions: String(init.result?.instructions ?? ''), tools };
}

/** Top-level schema check: required keys, JSON types, enums. Returns the problems found (empty = valid). */
export function schemaProblems(schema: any, args: any): string[] {
  const out: string[] = [];
  if (!schema || typeof schema !== 'object') return out;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return ['arguments are not an object'];
  for (const k of schema.required ?? []) if (args[k] === undefined || args[k] === null || args[k] === '') out.push(`missing required ${k}`);
  const props = schema.properties ?? {};
  for (const [k, v] of Object.entries<any>(args)) {
    const p = props[k];
    if (!p) { if (schema.additionalProperties === false) out.push(`unknown key ${k}`); continue; }
    const types: string[] = Array.isArray(p.type) ? p.type : p.type ? [p.type] : [];
    const actual = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
    const ok = !types.length || types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
    if (!ok) out.push(`${k}: ${actual}, expected ${types.join('|')}`);
    if (Array.isArray(p.enum) && !p.enum.includes(v)) out.push(`${k}: ${JSON.stringify(v)} not in enum`);
  }
  return out;
}

async function chat(sys: Sys, messages: any[], tools: any[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(OR, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: bearer(process.env.OPENROUTER_API_KEY) },
      body: JSON.stringify({ model: sys.model, messages, tools, temperature: sys.extra_body?.reasoning ? undefined : 0, max_tokens: 4000, usage: { include: true }, ...(sys.extra_body ?? {}) }),
      signal: AbortSignal.timeout(240_000),
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok && j.choices?.[0]) return j;
    if (attempt === 2) throw new Error(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
    await new Promise((res) => setTimeout(res, 5000 * (attempt + 1)));
  }
}

const { instructions, tools: mcpTools } = await connector();
// --override <file>: { tool: { description, parameters } } replaces the live definition, to test new wording before deploy.
const oi = process.argv.indexOf('--override');
const override: Record<string, { description: string; parameters: any }> = oi > 0 ? JSON.parse(readFileSync(process.argv[oi + 1], 'utf8')) : {};
for (const t of mcpTools) if (override[t.name]) { t.description = override[t.name].description; t.inputSchema = override[t.name].parameters; }
const toolDefs = mcpTools.map((t) => ({ type: 'function', function: { name: t.name, description: (t.description ?? '').slice(0, 1024), parameters: t.inputSchema ?? { type: 'object', properties: {} } } }));
const schemaOf = new Map(mcpTools.map((t) => [t.name, t.inputSchema]));
mkdirSync(outDir, { recursive: true });
const system = `You are answering a federal contracting question for a user, using the Mindy connector tools.\n\nMindy connector instructions:\n${instructions}`;

async function runSystem(sys: Sys) {
  const file = join(outDir, `${sys.id}.json`);
  const rows: any[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).rows : [];
  const done = new Set(rows.map((r) => r.id));
  for (const c of cases) {
    if (done.has(c.id)) continue;
    if (spent >= budget) { console.log(`budget reached, skip ${sys.id} ${c.id}`); break; }
    const row: any = { id: c.id, expect: c.expect };
    try {
      const j = await chat(sys, [{ role: 'system', content: system }, { role: 'user', content: c.prompt }], toolDefs);
      const cost = j.usage?.cost; if (typeof cost === 'number') { spent += cost; row.cost_usd = cost; } else row.cost_usd = null;
      const tc = j.choices[0].message?.tool_calls?.[0];
      if (!tc) { Object.assign(row, { tool: null, tool_right: false, args_valid: false, pass: false, note: 'answered without a tool' }); }
      else {
        let args: any = null, parseError = false;
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch { parseError = true; }
        const problems = parseError ? ['arguments are not valid JSON'] : schemaProblems(schemaOf.get(tc.function.name), args);
        const toolRight = c.expect.includes(tc.function.name);
        Object.assign(row, { tool: tc.function.name, args, tool_right: toolRight, args_valid: problems.length === 0, problems, pass: toolRight && problems.length === 0 });
      }
    } catch (e: any) { Object.assign(row, { error: e.message, tool: null, tool_right: false, args_valid: false, pass: false }); }
    rows.push(row);
    writeFileSync(file, JSON.stringify({ system: sys.id, model: sys.model, rows }, null, 1));
    console.log(`${sys.id} ${c.id}: ${row.pass ? 'pass' : 'FAIL'} ${row.tool ?? '-'} (spent $${spent.toFixed(2)})`);
  }
  return rows;
}

const results = await Promise.all(systems.map(async (s) => ({ s, rows: await runSystem(s) })));
const byTool: Record<string, Record<string, { pass: number; n: number }>> = {};
const byModel: Record<string, any> = {};
for (const { s, rows } of results) {
  const graded = rows.filter((r) => !r.error);
  byModel[s.id] = { cases: rows.length, errors: rows.length - graded.length, pass: graded.filter((r) => r.pass).length, tool_right: graded.filter((r) => r.tool_right).length, args_valid_when_right: graded.filter((r) => r.tool_right && r.args_valid).length, no_tool: graded.filter((r) => !r.tool).length, cost_usd: rows.some((r) => r.cost_usd === null) ? null : rows.reduce((a, r) => a + (r.cost_usd ?? 0), 0) };
  for (const r of rows) { const t = r.expect[0]; ((byTool[t] ??= {})[s.id] ??= { pass: 0, n: 0 }).n++; if (r.pass) byTool[t][s.id].pass++; }
}
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ run_date: new Date().toISOString().slice(0, 10), cases: cases.length, tools_offered: mcpTools.length, byModel, byTool }, null, 1));
console.log(JSON.stringify(byModel, null, 1));
console.log(`done, spent ~$${spent.toFixed(2)}`);
