/* eslint-disable @typescript-eslint/no-explicit-any -- untyped prompt files and stream events */
/**
 * "Ask Mindy in the app" arm for the harness comparison (Eric, 2026-12-12: reproduce harness v2 inside the Mindy app,
 * Haiku + harness vs Opus research mode as it runs today). Sends each question to a PREVIEW's /api/app/chat as a TEST
 * account, picks the engine per request with the staging header, and writes one transcript per answer in the same shape
 * as scripts/eval/mcp-arm/run.mts, so scripts/eval/mcp-arm/grade-pooled.mts grades both arms the same way.
 *
 * Usage (repo root):
 *   MI_AUTH_TOKEN=... npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/run.mts <outDir> --host <preview> \
 *     --email <test account> --configs research-opus-5.5,research-haiku-5.5-harness \
 *     --prompts docs/benchmarks/harness/frozen-v2-2026-12-11.json [--bench B1,B2,...] [--run 1] [--budget 40]
 *
 * Attached files (B1, B5) are pasted into the question, as the MCP arm does, so both arms see the same input.
 * Each answer must prove which engine answered: a config whose trace_usage lacks its engine notice is written with an
 * error and never graded as that config. Cost comes from the turn's trace_usage (null when any step is unpriced).
 * Writes <outDir>/<config>/<prompt>.r<N>.json; an existing file is skipped, so a stopped run resumes.
 *
 * Multi-turn cases (src/lib/evals/multi-turn.ts): a case with `turns` or `follow_up_of` sends its earlier messages
 * first, in one chat session with the history the app would send, and grades only the last answer. Every turn must
 * prove its engine; evidence is every turn's tool results; cost is the session's (unmeasured if any turn's is).
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { alreadySpent, carryAttempts, type AttemptCost } from '../../../src/lib/evals/pooled-grading';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { askChat } from '../../../src/lib/chat/eval/chat-client';
import { turnUsage } from '../../../src/lib/chat/eval/eval-run';
import { isUnmeasuredUsage } from '../../../src/lib/evals/history';
import { caseTurns, mergeTurns, type TurnResult } from '../../../src/lib/evals/multi-turn';
import { STAGING_CONFIG_HEADER, STAGING_MODEL_CONFIGS } from '../../../src/lib/chat/staging-model-config';

const outDir = process.argv[2];
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const host = arg('host'), email = arg('email');
const configs = (arg('configs') ?? '').split(',').filter(Boolean);
const runNo = arg('run') ?? '1';
const budget = Number(arg('budget') ?? 40);
const token = process.env.MI_AUTH_TOKEN ?? '';
if (!outDir || !host || !email || !configs.length || !token) {
  console.error('usage: MI_AUTH_TOKEN=... run.mts <outDir> --host <preview> --email <test account> --configs a,b [--prompts file] [--bench B1,B2] [--run N] [--budget USD]');
  process.exit(2);
}
if (/(^|\.)getmindy\.ai$/i.test(new URL(host).hostname)) { console.error('refusing a production host: use a preview'); process.exit(2); }

const FIX = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const files: Record<string, string> = { 'files/larkspur-capability-statement.txt': readFileSync(join(FIX, 'files/larkspur-capability-statement.txt'), 'utf8') };
const prompts: any[] = [];
const pf = arg('prompts');
if (pf) { const j = JSON.parse(readFileSync(pf, 'utf8')); prompts.push(...(j.held_out_questions ?? j.prompts ?? [])); }
const bench = arg('bench')?.split(',');
if (bench) prompts.push(...JSON.parse(readFileSync(join(FIX, 'prompts.json'), 'utf8')).prompts.filter((p: any) => bench.includes(p.id)));
const only = arg('only')?.split(',');
const todo = prompts.filter((p) => !only || only.includes(p.id));
const byId = new Map(prompts.map((p) => [p.id, p]));
// Resolve every chain before spending anything: a broken chain stops the run here.
for (const p of todo) caseTurns(p, byId);

/**
 * Proof that the configured engine answered. Research turns carry the engine:research_mode notice (research-mode.ts).
 * The app emits no harness notice (route.ts keeps the harness log on the stored trace only), so a -harness arm is proven
 * by research mode answering on the arm's harness model: without the harness, research mode answers on
 * ASK_MINDY_RESEARCH_MODEL (default Opus), which a harness arm never sets.
 */
const RESEARCH_NOTICE = 'engine:research_mode';
function engineError(config: string, notices: readonly string[], model: string | null): string | null {
  if (!config.startsWith('research-')) return null;
  if (!notices.includes(RESEARCH_NOTICE)) return `engine not proven: expected ${RESEARCH_NOTICE}, notices ${JSON.stringify(notices)}`;
  // Any harness arm (research-haiku-5.5-harness and its action-plan feature arms) sets the harness gate.
  if (STAGING_MODEL_CONFIGS[config]?.env?.ASK_MINDY_HARNESS !== 'true') return null;
  const want = STAGING_MODEL_CONFIGS[config]?.env?.ASK_MINDY_HARNESS_MODEL;
  if (!want) return `engine not proven: ${config} sets no ASK_MINDY_HARNESS_MODEL`;
  if (model !== want) return `engine not proven: harness model ${want} expected, answer model ${model ?? 'not reported'}`;
  return null;
}

// Every transcript of this run N in an arm's folder, whatever --only selects now: the budget is the run's, not the selection's.
function savedRunFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(`.r${runNo}.json`)).map((f) => join(dir, f));
}
// An unreadable saved transcript (for example a run stopped mid-write) is asked again later; its cost is unknown, never 0.
function readSavedCost(f: string): AttemptCost {
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return { cost_usd: null }; }
}
// --budget covers the whole run N: a re-run that resumes it starts from what every transcript already written for run N cost.
const prior = alreadySpent(configs.flatMap((c) => savedRunFiles(join(outDir, c))).map(readSavedCost));
let spent = prior.usd;
if (prior.usd || prior.unpriced) console.log(`resuming run ${runNo}: $${prior.usd.toFixed(2)} already spent${prior.unpriced ? `, ${prior.unpriced} answer(s) with no price (not counted)` : ''}`);
async function runOne(config: string, p: any) {
  const file = join(outDir, config, `${p.id}.r${runNo}.json`);
  let earlier: ReturnType<typeof carryAttempts> | null = null;
  // Resume: a saved answer is kept; a saved error (for example a stopped run) is asked again.
  if (existsSync(file)) {
    let prior: any = null;
    try { prior = JSON.parse(readFileSync(file, 'utf8')); } catch { /* unreadable: ask again */ }
    if (prior && !prior.error) return;
    earlier = carryAttempts(prior);
    console.log(`${config} ${p.id}: re-asking (saved ${prior ? `error: ${String(prior.error).slice(0, 80)}` : 'file unreadable'})`);
  }
  if (spent >= budget) { console.log(`budget reached, skip ${config} ${p.id}`); return; }
  const att = (p.attachments ?? []).map((a: string) => `\n\n--- Attached file: ${a.split('/').pop()} ---\n${files[a] ?? ''}`).join('');
  const msgs = caseTurns(p, byId);
  const sessionId = randomUUID();
  const history: Array<{ role: 'user' | 'assistant'; content: string; sources?: Record<string, unknown> }> = [];
  const results: TurnResult[] = [];
  const usageEvents: unknown[] = [];
  let answerModel: string | null = null, promptTokens = 0, completionTokens = 0, lastTotalMs: number | null = null;
  const t0 = Date.now();
  for (let i = 0; i < msgs.length; i++) {
    // The attachment goes with the first message, as a customer would paste it at the start of the session.
    const message = i === 0 ? msgs[i] + att : msgs[i];
    const t = await askChat({ host: host!, email: email!, token, message, history: [...history], sessionId, timeoutMs: 600_000, extraHeaders: { [STAGING_CONFIG_HEADER]: config } });
    const u = turnUsage(t.usage);
    const notices = (t.usage.at(-1)?.notices as string[] | undefined) ?? [];
    let error = t.error ?? null;
    if (!error) error = engineError(config, notices, u.answer_model);
    if (!error && !t.answer.trim()) error = 'empty answer';
    const cost = isUnmeasuredUsage(u) ? null : u.cost_usd;
    if (cost !== null) spent += cost;
    results.push({ answer: t.answer, evidence: t.evidence, error, cost_usd: cost, ttft_ms: t.timing?.ttft_ms ?? null, notices });
    usageEvents.push(...t.usage);
    answerModel = u.answer_model; promptTokens += u.prompt_tokens; completionTokens += u.completion_tokens; lastTotalMs = t.timing?.total_ms ?? null;
    if (error) break; // a later turn after a failed one would answer a different conversation
    // As the app does (MindyChatPanel): the answer's source ledger goes back with it, so "#12" and earlier ids resolve.
    history.push({ role: 'user', content: message }, { role: 'assistant', content: t.answer, ...(t.ledger ? { sources: t.ledger } : {}) });
  }
  const m = mergeTurns(results);
  // mergeTurns names the turn only when it saw more than one; a multi-turn case that failed on turn 1 says so too.
  if (m.error && msgs.length > 1 && results.length === 1) m.error = `turn 1 of ${msgs.length}: ${m.error}`;
  if (!m.error && results.length < msgs.length) m.error = `stopped after turn ${results.length} of ${msgs.length}`;
  const error = m.error, cost = m.cost_usd;
  const evidence = m.evidence as Awaited<ReturnType<typeof askChat>>['evidence'];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    id: p.id, run: Number(runNo), arm: 'app', system: config, model: answerModel, connector: host,
    answer: m.answer, turns: msgs.length > 1 ? msgs : undefined,
    tool_calls: evidence.map((e) => ({ tool: e.tool, args: e.args, tool_error: e.status !== 'success', result_excerpt: e.result_excerpt, truncated: !!e.truncated })),
    rounds: null, input_tokens: promptTokens, output_tokens: completionTokens, cost_usd: cost, ...(earlier ?? {}),
    // Time to first token is the graded (last) turn's; seconds is the whole session's wall time.
    ttft_ms: m.ttft_ms, seconds: Math.round((msgs.length > 1 || lastTotalMs === null ? Date.now() - t0 : lastTotalMs) / 1000),
    notices: m.notices, usage_events: usageEvents, error, run_date: new Date().toISOString().slice(0, 10),
  }, null, 1));
  console.log(`${config} ${p.id}${msgs.length > 1 ? ` (${msgs.length} turns)` : ''}: ${error ? 'ERROR ' + error.slice(0, 160) : 'ok'} tools=${evidence.length} ${cost === null ? 'cost unmeasured' : `$${cost.toFixed(3)}`} ${Math.round((Date.now() - t0) / 1000)}s (spent $${spent.toFixed(2)})`);
}

// Configs in parallel, prompts in order within a config (one turn at a time per engine).
await Promise.all(configs.map(async (c) => { for (const p of todo) await runOne(c, p); }));
console.log(`done, spent ~$${spent.toFixed(2)}`);
