/**
 * Before/after for the gpt-4o opt-up slots (gpt-4o -> gpt-6.1-terra): proposal bid gates and analyst bid/no-bid.
 * (Vault parse has its own eval: scripts/eval-cap-parse.ts --model <id>.)
 *
 * Same input, both models, through the real callLLM request builder (openaiModel = the model under test). Other
 * providers are removed from the chain, so a failed call is counted as a failure, never graded as the wrong model.
 *
 *   bid gates   N recent solicitation texts (pursuit_documents, doc_kind 'solicitation') from pursuits of the LISTED
 *               internal/test accounts only (Eric, 2026-12-12: never customers), with BID_GATES_DERIVE_PROMPT. The
 *               accounts come from ~/.config/mindy-evals/optup-accounts.txt (untracked; see src/lib/evals/eval-accounts.ts)
 *               and are never printed: the output names pursuits by pipeline id only.
 *               Reports: valid JSON, gates returned, and the gates side by side for a human read.
 *   bid/no-bid  N recent active opportunities with buildBidNoBidPrompt (profile 'not set', no competitor or
 *               predecessor block: the same controlled input for both models). Reports: valid output shape,
 *               recommendation agreement with the first model, and mean score difference.
 *
 * Reads only (no product rows are written); callLLM records its own cost rows in llm_usage_log under tool
 * 'optup_eval'. Spends about 2 x (N + N) calls.
 *
 * Usage (needs OPENAI_API_KEY + Supabase read access in .env.local, and the account file above):
 *   npx tsx --env-file=.env.local scripts/eval-optup-models.mts --n 15
 *   npx tsx --env-file=.env.local scripts/eval-optup-models.mts --n 15 --models gpt-4o,gpt-6.1-terra --out optup-eval.json
 */
import { writeFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { BID_GATES_DERIVE_PROMPT } from '../src/lib/proposal/bid-gates-prompt';
import { buildBidNoBidPrompt, parseAnalystJson } from '../src/lib/analyst/bid-no-bid-prompt';
import { loadEvalAccounts } from '../src/lib/evals/eval-accounts';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const n = Math.min(Math.max(Number(arg('--n') ?? 15), 1), 60);
const models = (arg('--models') ?? 'gpt-4o,gpt-6.1-terra').split(',').map((s) => s.trim()).filter(Boolean);
const outPath = arg('--out') ?? 'optup-eval.json';

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !process.env.OPENAI_API_KEY) {
    console.error('needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and OPENAI_API_KEY');
    process.exit(2);
  }
  const db = createClient(url, key);
  for (const k of ['GROQ_API_KEY', 'GROK_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_CHAIN']) delete process.env[k];
  const { callLLM } = await import('../src/lib/llm/call-llm');
  const run = async (model: string, system: string, user: string, maxTokens: number, temperature: number) => {
    try {
      const r = await callLLM({ system, user, json: true, maxTokens, temperature, job: 'reasoning', openaiModel: model, tool: 'optup_eval' });
      return r.model === model ? r.text : null;
    } catch {
      return null;
    }
  };

  // ── Bid gates ──
  let accounts: string[];
  try {
    accounts = loadEvalAccounts('optup');
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const { data: pursuits, error: pErr } = await db.from('user_pipeline').select('id').in('user_email', accounts).limit(1000);
  if (pErr) throw new Error(pErr.message);
  const pipelineIds = (pursuits ?? []).map((p: { id: string }) => p.id);
  const { data: docs, error: dErr } = pipelineIds.length
    ? await db.from('pursuit_documents')
      .select('pipeline_id, extracted_text').eq('doc_kind', 'solicitation').not('extracted_text', 'is', null)
      .in('pipeline_id', pipelineIds)
      .order('extracted_at', { ascending: false }).limit(n)
    : { data: [], error: null };
  if (dErr) throw new Error(dErr.message);
  if (!docs?.length) console.log('bid gates: the listed accounts have no solicitation documents on their pursuits (add one, or list another internal account)');
  const gates: Array<Record<string, unknown>> = [];
  const gateStats: Record<string, { valid: number; failed: number; gates: number }> = {};
  for (const m of models) gateStats[m] = { valid: 0, failed: 0, gates: 0 };
  for (const d of docs ?? []) {
    const row: Record<string, unknown> = { pipeline_id: d.pipeline_id };
    for (const m of models) {
      const text = await run(m, BID_GATES_DERIVE_PROMPT, String(d.extracted_text).slice(0, 40000), 1200, 0.1);
      if (text === null) { gateStats[m].failed += 1; row[m] = null; continue; }
      try {
        const parsed = JSON.parse(text.replace(/```json\n?|```\n?/g, '').trim());
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.gates) ? parsed.gates : [];
        gateStats[m].valid += 1;
        gateStats[m].gates += list.length;
        row[m] = list;
      } catch {
        row[m] = { invalid_json: text.slice(0, 300) };
      }
    }
    gates.push(row);
  }

  // ── Bid/no-bid ──
  const { data: opps, error: oErr } = await db.from('sam_opportunities').select('*')
    .eq('active', true).not('description', 'is', null).order('posted_date', { ascending: false }).limit(n);
  if (oErr) throw new Error(oErr.message);
  const bnb: Array<Record<string, unknown>> = [];
  const bnbStats: Record<string, { valid: number; failed: number; agree: number; scoreDiff: number }> = {};
  for (const m of models) bnbStats[m] = { valid: 0, failed: 0, agree: 0, scoreDiff: 0 };
  const system = 'You are a federal contracting BD analyst. You return only valid JSON in the exact shape requested — no markdown, no prose, no code fences.';
  for (const o of opps ?? []) {
    const prompt = buildBidNoBidPrompt(o, {}, [], '');
    const row: Record<string, unknown> = { notice_id: o.notice_id };
    let base: { recommendation: string; score: number } | null = null;
    for (const m of models) {
      const text = await run(m, system, prompt, 1200, 0.2);
      const out = text ? parseAnalystJson(text) : null;
      if (!text) bnbStats[m].failed += 1;
      if (out) {
        bnbStats[m].valid += 1;
        if (!base) base = out;
        if (out.recommendation === base.recommendation) bnbStats[m].agree += 1;
        bnbStats[m].scoreDiff += Math.abs(out.score - base.score);
      }
      row[m] = out ?? (text ? { invalid: text.slice(0, 300) } : null);
    }
    bnb.push(row);
  }

  console.log(`bid gates on ${docs?.length ?? 0} solicitations:`);
  for (const m of models) console.log(`  ${m}: valid JSON ${gateStats[m].valid}, failed ${gateStats[m].failed}, gates returned ${gateStats[m].gates}`);
  console.log(`bid/no-bid on ${opps?.length ?? 0} opportunities (agreement and score difference vs ${models[0]}):`);
  for (const m of models) {
    const v = bnbStats[m].valid;
    console.log(`  ${m}: valid ${v}, failed ${bnbStats[m].failed}, same recommendation ${bnbStats[m].agree}/${v}, mean |score diff| ${v ? (bnbStats[m].scoreDiff / v).toFixed(1) : '-'}`);
  }
  writeFileSync(outPath, JSON.stringify({ models, gates, bid_no_bid: bnb }, null, 2));
  console.log(`side-by-side outputs: ${outPath}`);
}

main().catch((e) => { console.error('failed:', (e as Error).message); process.exit(1); });
