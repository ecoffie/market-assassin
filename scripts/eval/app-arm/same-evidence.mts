/* eslint-disable @typescript-eslint/no-explicit-any -- run transcripts are untyped JSON */
/**
 * Same-evidence test (Eric 2026-12-20): Haiku and Fable write the action plan from IDENTICAL evidence, no tools, so the
 * plan judge compares reasoning only. Pool + prompt: src/lib/evals/same-evidence.ts.
 *
 * Reads the saved app-arm traces (READ ONLY; never writes there) and writes new traces in the run.mts format to --out,
 * one folder per arm, with tool_calls = the shared pool, so plan-judge.mts grounds every arm on the same evidence:
 *
 *   ANTHROPIC_API_KEY=... npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/same-evidence.mts <savedRunDir> \
 *     --out <newDir> [--prompts docs/benchmarks/action-plan/prompts.json] [--runs 1,2,3] [--only AP2,AP5] \
 *     [--sources research-haiku-5.5-harness,research-fable-5.2] [--arms se-haiku,se-haiku-ledger,se-fable] [--budget 40]
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/plan-judge.mts <newDir> --candidate se-haiku --reference se-fable ...
 *
 * Arms: se-haiku (claude-haiku-5-5, effort medium, as the harness arm), se-fable (claude-fable-5-2, effort high, as the
 * research arm), se-haiku-ledger (se-haiku plus the evidence-ledger pass of harness feature `ledger`, the one harness
 * change that needs no tools, so its effect on retention and judgment is measured on equal evidence). Every arm gets the
 * research-mode system prompt plus a no-tools note. Resumable: a saved answer without an error is kept, and its cost
 * counts toward --budget. A refusal or a cut-off answer is saved as an error, never as an answer.
 */
import Anthropic from '@anthropic-ai/sdk';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { researchSystemPrompt } from '../../../src/lib/ask-mindy/research-mode';
import { ledgerStep, unusedRecords } from '../../../src/lib/ask-mindy/harness/features';
import { costOf } from '../../../src/lib/llm/usage-cost';
import { normalizeUsage } from '../../../src/lib/llm/usage-normalize';
import { NO_TOOLS_NOTE, poolEvidence, sameEvidenceUserMessage, TOTAL_CHARS, PER_RESULT_CHARS, writerInputsSha256 } from '../../../src/lib/evals/same-evidence';
import { alreadySpent, carryAttempts } from '../../../src/lib/evals/pooled-grading';

const argv = process.argv.slice(2);
const arg = (k: string, d = '') => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const die = (m: string) => { console.error(m); process.exit(2); };
const savedDir = argv[0];
const outDir = arg('out');
if (!savedDir || savedDir.startsWith('--') || !outDir) die('usage: same-evidence.mts <savedRunDir> --out <newDir> [--prompts f] [--runs 1,2,3] [--only ids] [--arms a,b] [--budget USD]');
if (resolve(outDir) === resolve(savedDir) || resolve(outDir).startsWith(`${resolve(savedDir)}/`)) die('--out must be a new folder outside the saved run (the saved traces are read only)');

const ARMS: Record<string, { model: string; effort: string; ledger?: boolean }> = {
  'se-haiku': { model: 'claude-haiku-5-5', effort: 'medium' },
  'se-haiku-ledger': { model: 'claude-haiku-5-5', effort: 'medium', ledger: true },
  'se-fable': { model: 'claude-fable-5-2', effort: 'high' },
};
const arms = arg('arms', 'se-haiku,se-haiku-ledger,se-fable').split(',');
for (const a of arms) if (!ARMS[a]) die(`unknown arm ${a}; known: ${Object.keys(ARMS).join(', ')}`);
const sources = arg('sources', 'research-haiku-5.5-harness,research-fable-5.2').split(',');
const runs = arg('runs', '1,2,3').split(',').map(Number);
const only = new Set(arg('only').split(',').filter(Boolean));
const budget = Number(arg('budget', '40'));
const caps = { perResult: Number(arg('max-result-chars', String(PER_RESULT_CHARS))), total: Number(arg('max-chars', String(TOTAL_CHARS))) };
if (!Number.isFinite(budget) || budget <= 0) die('--budget must be a positive number of dollars');
const prompts: any[] = JSON.parse(readFileSync(arg('prompts', 'docs/benchmarks/action-plan/prompts.json'), 'utf8')).prompts;
const FIX = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const attachmentOf = (p: any) => (p.attachments ?? []).map((a: string) => `\n\n--- Attached file: ${a.split('/').pop()} ---\n${readFileSync(join(FIX, a), 'utf8')}`).join('');

const loadSaved = (sys: string, id: string, run: number): any | string => {
  const f = join(savedDir, sys, `${id}.r${run}.json`);
  if (!existsSync(f)) return `${sys} missing`;
  try { const t = JSON.parse(readFileSync(f, 'utf8')); return t.error ? `${sys} errored` : t; } catch { return `${sys} unreadable`; }
};

// Spend already on disk counts toward the budget (resume), including attempts a retry replaced (carryAttempts).
const onDisk: any[] = [];
for (const a of arms) {
  const d = join(outDir, a);
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d)) if (f.endsWith('.json')) { try { onDisk.push(JSON.parse(readFileSync(join(d, f), 'utf8'))); } catch { onDisk.push({ cost_usd: null }); } }
}
const prior = alreadySpent(onDisk);
let spent = prior.usd;
if (prior.unpriced) console.log(`note: ${prior.unpriced} earlier attempt(s) have no recorded cost; real spend is above $${spent.toFixed(2)}`);

const client = new Anthropic();
async function ask(model: string, effort: string, system: string, messages: Anthropic.MessageParam[]) {
  const res = await client.messages.stream({ model, max_tokens: 32000, system, messages, output_config: { effort } } as any).finalMessage();
  const usage = normalizeUsage(res.usage);
  const cost = costOf(model, usage);
  spent += cost;
  const text = res.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const error = res.stop_reason === 'refusal' ? `refusal${(res as any).stop_details?.category ? `:${(res as any).stop_details.category}` : ''}`
    : res.stop_reason === 'max_tokens' ? 'cut off at max_tokens' : !text.trim() ? 'empty answer' : null;
  return { res, text, cost, usage, error };
}

// --dry-run: no model calls. Prints each pool's size and an input-cost estimate (about 4 characters per token), priced
// by costOf so long-prompt tiers apply. Output is not included: Fable at effort high bills its thinking as output.
const dryRun = argv.includes('--dry-run');
let estimate = 0;
const skipped: string[] = [];
for (const p of prompts) {
  if (only.size && !only.has(p.id)) continue;
  for (const run of runs) {
    const saved = Object.fromEntries(sources.map((s) => [s, loadSaved(s, p.id, run)]));
    const bad = Object.values(saved).filter((v) => typeof v === 'string');
    if (bad.length) { skipped.push(`${p.id}.r${run}: ${bad.join(' + ')}`); console.log(`skip ${p.id}.r${run}: ${bad.join(' + ')}`); continue; }
    const pool = poolEvidence(Object.fromEntries(sources.map((s) => [s, saved[s].tool_calls ?? []])), caps);
    const today = saved[sources[sources.length - 1]].run_date ?? saved[sources[0]].run_date ?? new Date().toISOString().slice(0, 10);
    const system = `${researchSystemPrompt({ today })}\n\n${NO_TOOLS_NOTE}`;
    const user = sameEvidenceUserMessage(p.prompt, attachmentOf(p), pool.calls);
    const fromCounts = Object.fromEntries(sources.map((s) => [s, pool.calls.filter((c) => c.from.includes(s)).length]));
    if (dryRun) {
      const tokens = Math.round((system.length + user.length) / 4);
      const est = arms.reduce((sum, a) => sum + costOf(ARMS[a].model, { prompt_tokens: tokens, completion_tokens: 0 } as any) * (ARMS[a].ledger ? 2 : 1), 0);
      estimate += est;
      console.log(`${p.id}.r${run}: pool=${pool.calls.length} (${Object.entries(fromCounts).map(([k, v]) => `${k} ${v}`).join(', ')}) cut=${pool.cut} dropped=${pool.dropped} ~${tokens} input tokens, input ~$${est.toFixed(2)}`);
      continue;
    }
    for (const arm of arms) {
      const file = join(outDir, arm, `${p.id}.r${run}.json`);
      const cfg = ARMS[arm];
      const inputs_sha256 = writerInputsSha256({ system, user, model: cfg.model, effort: cfg.effort, ledger: !!cfg.ledger });
      const exists = existsSync(file);
      let previous: any = null;
      if (exists) {
        try { previous = JSON.parse(readFileSync(file, 'utf8')); } catch { previous = null; }
        // A saved answer is reused only if it was written from these exact inputs (Codex review of #3534); a resume
        // with other --sources, caps or traces stops instead of mixing two evidence pools in one comparison.
        if (previous && previous.same_evidence?.inputs_sha256 !== inputs_sha256) die(`${file} was written from different inputs (sources, caps or saved traces changed). Use a new --out folder.`);
        if (previous && !previous.error) continue;
      }
      if (spent >= budget) { console.log(`budget $${budget} reached, skip ${arm} ${p.id}.r${run}`); continue; }
      const t0 = Date.now();
      let answer = '', cost = 0, error: string | null = null, input = 0, output = 0, ledgerIds: string[] | null = null, thrown = false;
      try {
        const first = await ask(cfg.model, cfg.effort, system, [{ role: 'user', content: user }]);
        answer = first.text; cost += first.cost; error = first.error; input += first.usage?.prompt_tokens ?? 0; output += first.usage?.completion_tokens ?? 0;
        if (!error && cfg.ledger) {
          const items = unusedRecords(answer, pool.calls.map((c) => ({ tool: c.tool, result_excerpt: c.result_excerpt })));
          ledgerIds = items.map((x) => x.id);
          if (items.length && spent >= budget) error = 'ledger pass: budget reached';
          else if (items.length) {
            const second = await ask(cfg.model, cfg.effort, system, [
              { role: 'user', content: user },
              { role: 'assistant', content: first.res.content as any },
              { role: 'user', content: ledgerStep(items, answer) },
            ]);
            cost += second.cost; input += second.usage?.prompt_tokens ?? 0; output += second.usage?.completion_tokens ?? 0;
            if (second.error) error = `ledger pass: ${second.error}`; else answer = second.text;
          }
        }
      } catch (e) {
        // A request that threw may still have been billed (stream cut after generation began): its cost is unknown,
        // never zero (Codex review of #3534). Known passes stay in cost_usd; the failed one is counted as unpriced.
        thrown = true;
        error = e instanceof Anthropic.APIError ? `API ${e.status}: ${e.message.slice(0, 200)}` : String(e).slice(0, 200);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({
        id: p.id, run, arm: 'same-evidence', system: arm, model: cfg.model, answer,
        // truncated is false on purpose (Neon review of #3534): the writers saw exactly this text, so the judge's
        // "cut shorter than what the model saw" excuse must not apply. Cuts are listed in same_evidence.cut_calls.
        tool_calls: pool.calls.map((c) => ({ tool: c.tool, args: c.args, tool_error: false, result_excerpt: c.result_excerpt, truncated: false })),
        input_tokens: input, output_tokens: output, cost_usd: Number(cost.toFixed(5)),
        ...(() => {
          const carried = exists ? carryAttempts(previous) : { earlier_attempts_cost_usd: 0, earlier_attempts_unpriced: 0 };
          return { ...carried, earlier_attempts_unpriced: carried.earlier_attempts_unpriced + (thrown ? 1 : 0) };
        })(),
        seconds: Math.round((Date.now() - t0) / 1000), error, run_date: today,
        same_evidence: { sources, pool_calls: pool.calls.length, from: fromCounts, results_cut: pool.cut, results_dropped: pool.dropped, cut_calls: pool.calls.flatMap((c, i) => (c.truncated ? [i + 1] : [])), caps, ledger_records: ledgerIds, inputs_sha256 },
      }, null, 1));
      console.log(`${arm} ${p.id}.r${run}: ${error ? `ERROR ${error}` : 'ok'} pool=${pool.calls.length} cut=${pool.cut} dropped=${pool.dropped}${ledgerIds ? ` ledger=${ledgerIds.length}` : ''} $${cost.toFixed(3)} ${Math.round((Date.now() - t0) / 1000)}s (spent $${spent.toFixed(2)})`);
    }
  }
}
if (dryRun) console.log(`\ndry run: input cost estimate ~$${estimate.toFixed(2)}; add output: Fable at effort high bills thinking as output at $40/M, so allow ~$0.30-0.80 per Fable plan. No calls made.`);
console.log(`\ndone. spent $${spent.toFixed(2)} of $${budget}. skipped ${skipped.length}${skipped.length ? `: ${skipped.join('; ')}` : ''}`);
