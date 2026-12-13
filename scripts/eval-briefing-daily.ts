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
 * Run (paid; needs OPENAI_API_KEY):
 *   npx tsx --env-file=.env.local scripts/eval-briefing-daily.ts --model gpt-6-luna [--runs 2] [--case <id>]
 * Output: one line per call (tokens, finish reason, invented facts), then
 *   `longest output: N tokens over K call(s); ceiling C` — or `unknown (...)` if any call reported no usage.
 * A call that stops at the ceiling (finish_reason 'length') is HIT CEILING: production would reject that briefing
 * (TruncatedResponseError) and the true longest output is unknown (>= the ceiling).
 * Exit codes: 0 measured and grounded, 1 any call failed, hit the ceiling, reported no usage, returned unparsable JSON
 * or stated an invented fact, 2 bad arguments or no key.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { jobSlots, resolveSlot } from '../src/lib/llm/model-table';
import { recordLlmUsage } from '../src/lib/llm/usage-cost';
import { buildUserPrompt, DAILY_BRIEFING_MAX_TOKENS, SYSTEM_PROMPT } from '../src/lib/briefings/delivery/ai-briefing-generator';
import { extractAndParseJSON, openAiBriefingBody } from '../src/lib/briefings/delivery/llm-router';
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

async function main() {
  const argv = process.argv.slice(2);
  const at = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const model = at('--model') ?? resolveSlot(jobSlots('briefing.daily')[0]);
  const runs = Number(at('--runs') ?? '2');
  const only = at('--case');
  if (!model || model.startsWith('--') || !Number.isInteger(runs) || runs < 1) { console.error('usage: --model <id> [--runs N>=1] [--case <id>]'); process.exit(2); }
  const key = process.env.OPENAI_API_KEY;
  if (!key) { console.error('OPENAI_API_KEY is not set'); process.exit(2); }
  const cases = loadCases().filter((c) => !only || c.id === only);
  if (cases.length === 0) { console.error(`no case ${only}`); process.exit(2); }

  const ceiling = openAiBriefingBody(model, '', '', DAILY_BRIEFING_MAX_TOKENS).max_completion_tokens;
  const outputs: Array<number | undefined> = [];
  let bad = 0;
  let invented = 0;
  console.log(`model ${model} · ceiling ${ceiling} (answer budget ${DAILY_BRIEFING_MAX_TOKENS}) · ${cases.length} case(s) × ${runs} run(s)`);
  for (let r = 1; r <= runs; r++) {
    for (const c of cases) {
      const user = promptFor(c);
      const tag = `${c.id} r${r}`;
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(openAiBriefingBody(model, SYSTEM_PROMPT, user, DAILY_BRIEFING_MAX_TOKENS)),
      }).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as unknown as Response);
      if (!res.ok) { bad++; outputs.push(undefined); console.log(`${tag}: FAILED ${res.status} ${(await res.text()).slice(0, 160)}`); continue; }
      const j = (await res.json()) as { usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: Array<{ finish_reason?: string; message?: { content?: string } }> };
      await recordLlmUsage({ tool: 'eval_briefing_daily', job: 'eval_briefing_daily', provider: 'openai', model, usage: j.usage });
      const out = j.usage?.completion_tokens;
      const finish = j.choices?.[0]?.finish_reason ?? 'unknown';
      outputs.push(typeof out === 'number' ? out : undefined);
      if (finish === 'length') bad++;
      let facts = '';
      try {
        const briefing = extractAndParseJSON<DailyBriefingOutput>(j.choices?.[0]?.message?.content ?? '');
        const g = groundBriefing(briefing, user, agenciesOf(c));
        invented += g.invented.length;
        facts = `${briefing.opportunities?.length ?? 0} opps, ${briefing.teamingPlays?.length ?? 0} plays · invented ${g.invented.length}`
          + (g.invented.length ? `: ${g.invented.map((f) => `${f.kind} ${JSON.stringify(f.value)}`).join('; ')}` : '')
          + (g.unsourced.length ? ` · unsourced primes (info): ${g.unsourced.join('; ')}` : '');
      } catch (e) {
        if (finish !== 'length') bad++;
        facts = `UNPARSABLE: ${(e as Error).message.slice(0, 120)}`;
      }
      console.log(`${tag}: in ${j.usage?.prompt_tokens ?? '?'} · ${typeof out === 'number' ? `${out} tokens` : 'no usage reported'} · finish ${finish}${finish === 'length' ? ' · HIT CEILING' : ''} · ${facts}`);
    }
  }
  console.log(longestOutputLine(outputs, ceiling));
  console.log(`invented facts: ${invented} over ${outputs.length} call(s)`);
  process.exit(bad || invented || outputs.some((o) => o === undefined) ? 1 : 0);
}

if (process.argv[1]?.endsWith('eval-briefing-daily.ts')) main().catch((e) => { console.error(e); process.exit(1); });
