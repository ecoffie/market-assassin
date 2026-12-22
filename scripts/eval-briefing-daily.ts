/**
 * Daily briefing output measurement + no-invented-facts check (GPT-4o retirement, slot 9: `briefing.daily:openai`).
 *
 * model-table.params.unit.test.ts (#3331) refuses a new default for `briefing.daily:openai` until
 * src/lib/llm/model-output-ceilings.json records that model's LONGEST measured output, the ceiling the router sends and
 * the evidence. This script produces those numbers, and checks that the briefing states no fact its input lacks.
 *
 * Production pieces, imported (not copied): the daily SYSTEM_PROMPT, buildUserPrompt and DAILY_BRIEFING_MAX_TOKENS
 * (src/lib/briefings/delivery/ai-briefing-generator.ts) and the router's OpenAI request body, openAiBriefingBody
 * (src/lib/briefings/delivery/llm-router.ts: max_completion_tokens doubled for a reasoning-family model, reasoning_effort
 * 'none', JSON mode). The reported ceiling is that body's max_completion_tokens for the model measured.
 * Inputs: scripts/eval-fixtures/briefing-daily/cases.json — 10 synthetic briefings in the shapes the precompute and
 * send paths build (recompete rows, R&D multisite rows, one per-user snapshot with awards / contractors / a web
 * signal). Real agency names, fictional companies, generated contract numbers. No customer data. Lenses are seeded by
 * the case id, so every run sends the same prompts; no recent-angle memory (no database read).
 *
 * Grounding (src/lib/briefings/eval/daily-grounding.ts): every dollar amount, notice id / solicitation or contract
 * number, agency name and incumbent the briefing states must appear in that case's input. Any invented fact fails.
 *
 * Arms (src/lib/llm/eval-arms.ts): run the same command once per arm and read the lines side by side.
 *  - candidate: the model proposed for the slot (e.g. gpt-6-luna);
 *  - floor (today): the slot's model today (`resolveSlot(briefing.daily)[0]`, gpt-4o-mini unless overridden), the
 *    "no worse than today" bar;
 *  - reference (ceiling): any `claude-*` model (e.g. claude-opus-5-5), sent through Anthropic with the router's own
 *    Claude request (anthropicBriefingBody + claudeBriefingPrompt in llm-router.ts: the same system prompt and user
 *    prompt in one user turn, twice the answer budget on a 5.x model, plus thinking headroom). It is scored by the
 *    same grounding check. It shows the headroom above the candidate; it is never the answer key. The model printed
 *    as `served` is the id the response reports.
 *
 * Run (paid; needs OPENAI_API_KEY, or BRIEFING_ANTHROPIC_API_KEY / ANTHROPIC_API_KEY for a claude-* reference):
 *   npx tsx --env-file=.env.local scripts/eval-briefing-daily.ts --model gpt-6-luna [--runs 2] [--case <id>] [--out <dir>]
 * `--out <dir>` saves every briefing with the checker's verdict (savedReplyPath), so a flag can be checked by hand.
 *   npx tsx --env-file=.env.local scripts/eval-briefing-daily.ts --model claude-opus-5-5 [--runs 2]
 * Output: one line per call (tokens, finish reason, invented facts), then
 *   `longest output: N tokens over K call(s); ceiling C` — or `unknown (...)` if any call reported no usage.
 *   Every line starts with its arm: `[candidate]`, `[floor (today)]` or `[reference (ceiling)]`.
 * A call that stops at the ceiling (finish_reason 'length') is HIT CEILING: production would reject that briefing
 * (TruncatedResponseError) and the true longest output is unknown (>= the ceiling).
 * Exit codes: 0 measured and grounded, 1 any call failed, hit the ceiling, reported no usage, returned unparsable JSON
 * or stated an invented fact, 2 bad arguments or no key.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { jobSlots, resolveSlot } from '../src/lib/llm/model-table';
import { recordLlmUsage } from '../src/lib/llm/usage-cost';
import { buildUserPrompt, DAILY_BRIEFING_MAX_TOKENS, SYSTEM_PROMPT } from '../src/lib/briefings/delivery/ai-briefing-generator';
import { anthropicBriefingBody, claudeBriefingPrompt, extractAndParseJSON, openAiBriefingBody } from '../src/lib/briefings/delivery/llm-router';
import { anthropicCallResult, anthropicHeaders, armLine, evalArm, type EvalArm } from '../src/lib/llm/eval-arms';
import { pickBriefingLenses, seedFromString } from '../src/lib/briefings/lenses';
import { groundBriefing, longestOutputLine, type DailyBriefingOutput } from '../src/lib/briefings/eval/daily-grounding';

type Prompt = Parameters<typeof buildUserPrompt>;
export interface DailyCase { id: string; profile: Prompt[0]; data: Prompt[1] }

export const FIXTURE = join(process.cwd(), 'scripts/eval-fixtures/briefing-daily/cases.json');

export function loadCases(path = FIXTURE): DailyCase[] {
  return (JSON.parse(readFileSync(path, 'utf8')) as { cases: DailyCase[] }).cases;
}

/** The user prompt production builds for this input (lenses seeded by the case id; no recent-angle memory). */
export function promptFor(c: DailyCase): string {
  return buildUserPrompt(c.profile, c.data, undefined, [], pickBriefingLenses(2, seedFromString(c.id)));
}

/** Every agency, sub-agency and office name in a case's input (initials such as "DISA" are checked against these). */
export function agenciesOf(c: DailyCase): string[] {
  const d = c.data;
  return [...new Set([
    ...c.profile.agencies,
    ...d.recompetes.flatMap((r) => [r.department, r.agency, r.contractingOfficeName]),
    ...d.awards.flatMap((a) => [a.awardingAgency, a.awardingSubAgency, a.awardingOffice, a.fundingAgency]),
    ...d.webSignals.map((w) => w.agency ?? ''),
    ...d.multisiteOpps.flatMap((o) => [o.agency, o.subAgency ?? '']),
  ].filter(Boolean))];
}

/**
 * Where `--out <dir>` saves one call's briefing: <dir>/<model>/<case>-r<run>.json. The raw text and the checker's verdict
 * sit together, so any flagged fact can be checked by hand against the briefing that stated it (2026-12-22: 252 flags
 * could only be read as one-line summaries, because no briefing was saved).
 */
export function savedReplyPath(out: string, model: string, caseId: string, run: number): string {
  return join(out, model.replace(/[^\w.-]+/g, '_'), `${caseId}-r${run}.json`);
}

/** One measured call, the same fields whichever provider answered. */
interface Call { ok: boolean; status: number; error?: string; usage?: unknown; inputTokens?: number; outputTokens?: number; finish: string; text: string; servedModel?: string }

const failed = (e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as unknown as Response;

/** The request a model's arm sends: the router's OpenAI body, or (reference) the router's Claude body. */
export function requestFor(arm: EvalArm, model: string, user: string, key: string): { url: string; init: RequestInit } {
  if (arm === 'reference') {
    return {
      url: 'https://api.anthropic.com/v1/messages',
      init: { method: 'POST', headers: anthropicHeaders(key), body: JSON.stringify(anthropicBriefingBody(model, claudeBriefingPrompt(SYSTEM_PROMPT, user), DAILY_BRIEFING_MAX_TOKENS)) },
    };
  }
  return {
    url: 'https://api.openai.com/v1/chat/completions',
    init: { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(openAiBriefingBody(model, SYSTEM_PROMPT, user, DAILY_BRIEFING_MAX_TOKENS)) },
  };
}

/** The output ceiling the router sends this model (max_tokens for Claude, max_completion_tokens for OpenAI). */
export function ceilingFor(arm: EvalArm, model: string): number {
  return arm === 'reference'
    ? anthropicBriefingBody(model, '', DAILY_BRIEFING_MAX_TOKENS).max_tokens
    : openAiBriefingBody(model, '', '', DAILY_BRIEFING_MAX_TOKENS).max_completion_tokens;
}

async function call(arm: EvalArm, model: string, user: string, key: string): Promise<Call> {
  const { url, init } = requestFor(arm, model, user, key);
  const res = await fetch(url, init).catch(failed);
  if (!res.ok) return { ok: false, status: res.status, error: (await res.text()).slice(0, 160), finish: 'unknown', text: '' };
  if (arm === 'reference') {
    const j = (await res.json()) as Parameters<typeof anthropicCallResult>[0];
    return { ok: true, status: res.status, usage: j.usage, ...anthropicCallResult(j) };
  }
  const j = (await res.json()) as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: Array<{ finish_reason?: string; message?: { content?: string } }> };
  return {
    ok: true, status: res.status, usage: j.usage, inputTokens: j.usage?.prompt_tokens, outputTokens: j.usage?.completion_tokens,
    finish: j.choices?.[0]?.finish_reason ?? 'unknown', text: j.choices?.[0]?.message?.content ?? '', servedModel: j.model,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const at = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const model = at('--model') ?? resolveSlot(jobSlots('briefing.daily')[0]);
  const runs = Number(at('--runs') ?? '2');
  const only = at('--case');
  const outDir = at('--out');
  if (!model || model.startsWith('--') || !Number.isInteger(runs) || runs < 1) { console.error('usage: --model <id> [--runs N>=1] [--case <id>]'); process.exit(2); }
  const arm = evalArm(model, resolveSlot(jobSlots('briefing.daily')[0]));
  // The reference arm uses the key the briefing router's Claude fallback uses.
  const key = arm === 'reference' ? (process.env.BRIEFING_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY) : process.env.OPENAI_API_KEY;
  if (!key) { console.error(arm === 'reference' ? 'BRIEFING_ANTHROPIC_API_KEY / ANTHROPIC_API_KEY is not set' : 'OPENAI_API_KEY is not set'); process.exit(2); }
  const cases = loadCases().filter((c) => !only || c.id === only);
  if (cases.length === 0) { console.error(`no case ${only}`); process.exit(2); }

  const ceiling = ceilingFor(arm, model);
  const outputs: Array<number | undefined> = [];
  let bad = 0;
  let invented = 0;
  console.log(armLine(arm, `model ${model} · ceiling ${ceiling} (answer budget ${DAILY_BRIEFING_MAX_TOKENS}) · ${cases.length} case(s) × ${runs} run(s)`));
  if (arm === 'reference') console.log(armLine(arm, 'scored by the same grounding check as the candidate; a ceiling to show headroom, never the answer key'));
  for (let r = 1; r <= runs; r++) {
    for (const c of cases) {
      const user = promptFor(c);
      const tag = `${c.id} r${r}`;
      const j = await call(arm, model, user, key);
      if (!j.ok) { bad++; outputs.push(undefined); console.log(armLine(arm, `${tag}: FAILED ${j.status} ${j.error}`)); continue; }
      await recordLlmUsage({
        tool: 'eval_briefing_daily',
        job: arm === 'reference' ? 'eval_briefing_daily_reference' : 'eval_briefing_daily',
        provider: arm === 'reference' ? 'claude' : 'openai',
        model: arm === 'reference' ? (j.servedModel || model) : model,
        usage: j.usage as Parameters<typeof recordLlmUsage>[0]['usage'],
      });
      const out = j.outputTokens;
      const finish = j.finish;
      outputs.push(typeof out === 'number' ? out : undefined);
      if (finish === 'length') bad++;
      let facts = '';
      const save = (verdict: Record<string, unknown>) => {
        if (!outDir) return;
        const file = savedReplyPath(outDir, model, c.id, r);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, JSON.stringify({ model, arm, case: c.id, run: r, finish, outputTokens: out ?? null, ...verdict, text: j.text }, null, 2));
      };
      try {
        const briefing = extractAndParseJSON<DailyBriefingOutput>(j.text);
        const g = groundBriefing(briefing, user, agenciesOf(c));
        save({ invented: g.invented, unsourced: g.unsourced });
        invented += g.invented.length;
        facts = `${briefing.opportunities?.length ?? 0} opps, ${briefing.teamingPlays?.length ?? 0} plays · invented ${g.invented.length}`
          + (g.invented.length ? `: ${g.invented.map((f) => `${f.kind} ${JSON.stringify(f.value)}`).join('; ')}` : '')
          + (g.unsourced.length ? ` · unsourced primes (info): ${g.unsourced.join('; ')}` : '');
      } catch (e) {
        if (finish !== 'length') bad++;
        facts = `UNPARSABLE: ${(e as Error).message.slice(0, 120)}`;
        save({ unparsable: (e as Error).message.slice(0, 300) });
      }
      const served = arm === 'reference' ? ` · served ${j.servedModel ?? 'unknown'}` : '';
      console.log(armLine(arm, `${tag}: in ${j.inputTokens ?? '?'} · ${typeof out === 'number' ? `${out} tokens` : 'no usage reported'} · finish ${finish}${finish === 'length' ? ' · HIT CEILING' : ''}${served} · ${facts}`));
    }
  }
  console.log(armLine(arm, longestOutputLine(outputs, ceiling)));
  console.log(armLine(arm, `invented facts: ${invented} over ${outputs.length} call(s)`));
  process.exit(bad || invented || outputs.some((o) => o === undefined) ? 1 : 0);
}

if (process.argv[1]?.endsWith('eval-briefing-daily.ts')) main().catch((e) => { console.error(e); process.exit(1); });
