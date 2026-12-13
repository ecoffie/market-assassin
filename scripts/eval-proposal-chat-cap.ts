/**
 * Proposal chat output measurement (GPT-4o retirement, slot 8: CALL_SITE_SLOTS.proposalChat).
 *
 * model-table.params.unit.test.ts (#3331) refuses a new default for `proposal.chat:proposalChat` until
 * src/lib/llm/model-output-ceilings.json records that model's LONGEST measured output, the ceiling the route sends
 * (MAX_TOKENS in src/app/api/app/proposal/chat/route.ts) and the evidence. This script produces those numbers.
 *
 * It sends the route's REAL system prompt (read from the route source, so it can't drift) and the route's own user-turn
 * shape (`<ask>\n\n---\nUSE ONLY THIS CONTEXT (the user's own docs):\n<context>`) with the same OpenAI params the
 * route builds (openAiChatParams: max_completion_tokens + reasoning_effort 'none' for GPT-5/6, temperature +
 * max_tokens otherwise). Context is synthetic and public only: the baseline benchmark's fictional capability
 * statement and the compliance-matrix suite's synthetic Sections L/M and PWS. No customer data.
 *
 * The asks lean long (full volumes, narratives, tables), because the number that matters is the LONGEST output.
 *
 * This script measures OUTPUT LENGTH ONLY. It has no quality check: it does not score what any model writes.
 *
 * Arms (src/lib/llm/eval-arms.ts): run the same command once per arm and read the lines side by side.
 *  - candidate: the model proposed for the slot (e.g. gpt-6.1-terra);
 *  - floor (today): the slot's model today (CALL_SITE_SLOTS.proposalChat, gpt-4o unless overridden);
 *  - reference (ceiling): any `claude-*` model (e.g. claude-opus-5-5), sent through Anthropic Messages with the same
 *    route system prompt (as `system`) and the same user turn. Budget: the route's MAX_TOKENS as the answer budget,
 *    through claudeShortCallParams (a 5.x model gets low effort plus fixed thinking headroom, so thinking cannot eat
 *    the answer budget; the reported ceiling is the max_tokens sent). No temperature: Claude 5.x rejects a non-default
 *    one (src/lib/llm/call-llm.ts). Its length is a reference point, never the answer key. The model printed as
 *    `served` is the id the response reports.
 *
 * Run (paid; needs OPENAI_API_KEY, or ANTHROPIC_API_KEY for a claude-* reference):
 *   npx tsx --env-file=.env.local scripts/eval-proposal-chat-cap.ts --model gpt-6.1-terra [--runs 2]
 *   npx tsx --env-file=.env.local scripts/eval-proposal-chat-cap.ts --model claude-opus-5-5 [--runs 2]
 * Output: one line per call (tokens, finish reason), then
 *   `longest output: N tokens over K call(s); ceiling C` — or `unknown (...)` if any call reported no usage.
 *   Every line starts with its arm: `[candidate]`, `[floor (today)]` or `[reference (ceiling)]`.
 * A call that stops at the ceiling (finish_reason 'length') is reported as HIT CEILING: the true longest output is
 * then unknown (>= the ceiling), and the slot must not move until the ceiling or the prompt changes.
 * Exit codes: 0 measured, 1 any call failed or hit the ceiling, 2 bad arguments or no key.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { CALL_SITE_SLOTS, resolveSlot } from '../src/lib/llm/model-table';
import { openAiChatParams } from '../src/lib/chat/planner-config';
import { recordLlmUsage } from '../src/lib/llm/usage-cost';
import { claudeShortCallParams } from '../src/lib/llm/claude-models';
import { anthropicCallResult, anthropicHeaders, armLine, evalArm, type EvalArm } from '../src/lib/llm/eval-arms';

const ROOT = process.cwd();
const ROUTE = join(ROOT, 'src/app/api/app/proposal/chat/route.ts');

/** The route's constants, read from its source so the measurement can never drift from production. */
export function routeConstants(src: string): { system: string; maxTokens: number; temperature: number } {
  const sys = src.match(/const SYSTEM_PROMPT = `([\s\S]*?)`;/);
  const max = src.match(/const MAX_TOKENS = (\d+);/);
  const temp = src.match(/const TEMPERATURE = ([\d.]+);/);
  if (!sys || !max || !temp) throw new Error('could not read SYSTEM_PROMPT / MAX_TOKENS / TEMPERATURE from the proposal chat route');
  return { system: sys[1], maxTokens: Number(max[1]), temperature: Number(temp[1]) };
}

const ASKS = [
  'Draft the complete Technical Approach volume for this solicitation, covering every PWS task in order.',
  'Write the full Management Approach section: staffing plan, key personnel, quality control and transition-in.',
  'Write past performance narratives for every contract in the capability statement, each tied to the PWS.',
  'Build a compliance matrix table mapping every Section L instruction and Section M factor to where we answer it.',
  'Write the executive summary and cover letter for this proposal.',
  'How many pages may the proposal be, and when is it due?',
];

function context(): string {
  const cap = readFileSync(join(ROOT, 'tests/fixtures/claude-mcp-baseline/files/larkspur-capability-statement.txt'), 'utf8');
  const cases = JSON.parse(readFileSync(join(ROOT, 'evals/cases/compliance-matrix.json'), 'utf8')) as { sources?: Record<string, { filename?: string; text?: string }> };
  const rfp = Object.values(cases.sources ?? {}).map((s) => `${s.filename ?? 'document'}\n${s.text ?? ''}`).join('\n\n');
  return [`COMPANY PROFILE:\n${cap}`, `RFP / SOLICITATION TEXT (synthetic) — relevant excerpts:\n${rfp}`].join('\n\n---\n\n');
}

/** The route's user turn: the ask, then the user's own docs. */
export function userTurn(ask: string, ctx: string): string {
  return `${ask}\n\n---\nUSE ONLY THIS CONTEXT (the user's own docs):\n${ctx}`;
}

/** The request one arm sends: the route's OpenAI params, or (reference) the same system prompt and user turn to Claude. */
export function requestFor(
  arm: EvalArm, model: string, system: string, user: string, c: { maxTokens: number; temperature: number }, key: string,
): { url: string; init: RequestInit; ceiling: number } {
  if (arm === 'reference') {
    const params = claudeShortCallParams(model, c.maxTokens);
    return {
      url: 'https://api.anthropic.com/v1/messages',
      init: { method: 'POST', headers: anthropicHeaders(key), body: JSON.stringify({ model, ...params, system, messages: [{ role: 'user', content: user }] }) },
      ceiling: params.max_tokens,
    };
  }
  const params = openAiChatParams(model, { temperature: c.temperature, maxTokens: c.maxTokens });
  return {
    url: 'https://api.openai.com/v1/chat/completions',
    init: {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...params }),
    },
    ceiling: c.maxTokens,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const at = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const model = at('--model') ?? resolveSlot(CALL_SITE_SLOTS.proposalChat);
  const runs = Number(at('--runs') ?? '2');
  if (!model || model.startsWith('--') || !Number.isInteger(runs) || runs < 1) { console.error('usage: --model <id> [--runs N>=1]'); process.exit(2); }
  const arm = evalArm(model, resolveSlot(CALL_SITE_SLOTS.proposalChat));
  const key = arm === 'reference' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY;
  if (!key) { console.error(arm === 'reference' ? 'ANTHROPIC_API_KEY is not set' : 'OPENAI_API_KEY is not set'); process.exit(2); }

  const { system, maxTokens, temperature } = routeConstants(readFileSync(ROUTE, 'utf8'));
  const ctx = context();
  const outputs: number[] = [];
  let calls = 0;
  let bad = 0;
  const ceiling = requestFor(arm, model, '', '', { maxTokens, temperature }, '').ceiling;
  console.log(armLine(arm, `model ${model} · ceiling ${ceiling}${ceiling !== maxTokens ? ` (answer budget ${maxTokens})` : ''} · ${ASKS.length} asks × ${runs} run(s)`));
  console.log(armLine(arm, 'output length only: this script has no quality check and does not score what the model writes'));
  for (let r = 1; r <= runs; r++) {
    for (const [i, ask] of ASKS.entries()) {
      calls++;
      const { url, init } = requestFor(arm, model, system, userTurn(ask, ctx), { maxTokens, temperature }, key);
      const res = await fetch(url, init).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as unknown as Response);
      if (!res.ok) { bad++; console.log(armLine(arm, `ask ${i + 1} r${r}: FAILED ${res.status} ${(await res.text()).slice(0, 160)}`)); continue; }
      let out: number | undefined;
      let finish: string;
      let servedModel: string | undefined;
      let usage: Parameters<typeof recordLlmUsage>[0]['usage'];
      if (arm === 'reference') {
        const raw = (await res.json()) as Parameters<typeof anthropicCallResult>[0];
        const a = anthropicCallResult(raw);
        ({ outputTokens: out, finish } = a);
        servedModel = a.servedModel;
        usage = raw.usage;
      } else {
        const j = (await res.json()) as { usage?: { completion_tokens?: number }; choices?: Array<{ finish_reason?: string }> };
        out = j.usage?.completion_tokens;
        finish = j.choices?.[0]?.finish_reason ?? 'unknown';
        usage = j.usage;
      }
      await recordLlmUsage({
        tool: 'eval_proposal_chat_cap',
        job: arm === 'reference' ? 'proposal.chat.reference' : 'proposal.chat',
        provider: arm === 'reference' ? 'claude' : 'openai',
        model: servedModel || model,
        usage,
      });
      if (finish === 'length') bad++;
      if (typeof out === 'number') outputs.push(out);
      const served = arm === 'reference' ? ` · served ${servedModel ?? 'unknown'}` : '';
      console.log(armLine(arm, `ask ${i + 1} r${r}: ${typeof out === 'number' ? `${out} tokens` : 'no usage reported'} · finish ${finish}${finish === 'length' ? ' · HIT CEILING' : ''}${served}`));
    }
  }
  // Unknown is never zero: a call with no usage makes the longest output unknown, not the max of the rest.
  console.log(armLine(arm, outputs.length === calls
    ? `longest output: ${Math.max(...outputs)} tokens over ${calls} call(s); ceiling ${ceiling}`
    : `longest output: unknown (${outputs.length}/${calls} calls reported usage); ceiling ${ceiling}`));
  process.exit(bad || outputs.length !== calls ? 1 : 0);
}

if (process.argv[1]?.endsWith('eval-proposal-chat-cap.ts')) main().catch((e) => { console.error(e); process.exit(1); });
