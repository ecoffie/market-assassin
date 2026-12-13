/**
 * Bid gates + bid/no-bid on the same inputs, per model (GPT-4o retirement, slots 6-7: CALL_SITE_SLOTS.proposalBidGates
 * and CALL_SITE_SLOTS.bidNoBid). Measures; changes no default. Replaces the #3276 eval (eval-optup-models.mts), which
 * ordered by a column that does not exist and sent an empty company profile. Pure rules: src/lib/evals/bid-models.ts.
 *
 * Each call goes through the real callLLM request builder with the route's own prompt, system message, maxTokens,
 * temperature and job (src/lib/proposal/bid-gates-prompt.ts, src/lib/analyst/bid-no-bid-prompt.ts), openaiModel = the
 * model under test. Every other provider key is removed, so a failed call counts as a failure, never as another model.
 * The OpenAI request and response are observed on the wire, so the ceiling reported is the one actually sent
 * (callLLM doubles maxTokens for GPT-5/6) and a call cut off at the ceiling is seen even though callLLM throws on it.
 *
 *   bid gates   N most recently extracted solicitation texts (pursuit_documents.extracted_at) on pursuits of the
 *               LISTED internal/test accounts only (~/.config/mindy-evals/bid-models-accounts.txt, untracked; see
 *               src/lib/evals/eval-accounts.ts). Reports valid output, failures, gates returned.
 *   bid/no-bid  N active opportunities (about half in the profile's NAICS, the rest most recent) with the company
 *               profile of the first listed account that has one (printed as account_<n>, never the address). Refuses
 *               to run (exit 2) when no listed account has a profile with NAICS codes. No competitor or predecessor
 *               block (the route fetches those live): the same controlled input for every model. Reports valid
 *               output, failures, agreement with the first model and mean |score diff|.
 *   per task    `longest output: N tokens over K call(s); ceiling C` (or `unknown (...)`): the number #3331's ceilings
 *               entry (src/lib/llm/model-output-ceilings.json) needs before a slot default may change.
 *
 * Database: reads only. callLLM itself logs each call's cost to llm_usage_log under tool 'eval_bid_models'.
 * Cost: about models x 2N OpenAI calls.
 *
 * Usage (needs OPENAI_API_KEY, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and the account file):
 *   npx tsx --env-file=.env.local scripts/eval-bid-models.mts --n 15 --models gpt-4o,gpt-6.1-terra
 * Side-by-side outputs go to --out (default: bid-models-eval.json in the OS temp dir, never the repo: they hold
 * internal pursuit text).
 * Exit codes: 0 every call measured under its ceiling; 1 any call failed, reported no usage or hit the ceiling;
 *             2 bad arguments, missing keys, no account list, or no profile (nothing was sent).
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { BID_GATES_DERIVE_PROMPT, BID_GATES_CALL } from '../src/lib/proposal/bid-gates-prompt';
import { buildBidNoBidPrompt, parseAnalystJson, BID_NO_BID_SYSTEM, BID_NO_BID_CALL } from '../src/lib/analyst/bid-no-bid-prompt';
import { loadEvalAccounts } from '../src/lib/evals/eval-accounts';
import {
  parseBidModelArgs, pickEvalProfile, callRecord, longestOutput, agreementWithBaseline, parseGates,
  type CallRecord, type Verdict,
} from '../src/lib/evals/bid-models';

function stop(msg: string, code: number): never {
  console.error(msg);
  process.exit(code);
}

async function main() {
  const args = parseBidModelArgs(process.argv.slice(2));
  if ('error' in args) stop(`${args.error}\nusage: --n <1-60> --models gpt-4o,gpt-6.1-terra [--out file.json]`, 2);
  const { n, models } = args;
  const outPath = args.out ?? join(tmpdir(), 'bid-models-eval.json');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !process.env.OPENAI_API_KEY) stop('needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and OPENAI_API_KEY', 2);
  let accounts: string[];
  try {
    accounts = loadEvalAccounts('bid-models');
  } catch (e) {
    stop((e as Error).message, 2);
  }
  const db = createClient(url, key);

  // ── Inputs (reads only), all loaded before the first paid call ──
  const { data: profRows, error: profErr } = await db.from('user_notification_settings')
    .select('user_email, naics_codes, business_type, set_aside_preferences, agencies').in('user_email', accounts).limit(1000);
  if (profErr) stop(`profile read failed: ${profErr.message}`, 2);
  const picked = pickEvalProfile(accounts, profRows ?? []);
  if ('error' in picked) stop(picked.error, 2);
  const profile = { ...picked.profile, user_email: undefined };
  console.log(`company profile: account_${picked.index} (fields set: ${picked.fields.join(', ')})`);

  const { data: pursuits, error: pErr } = await db.from('user_pipeline').select('id').in('user_email', accounts).limit(1000);
  if (pErr) stop(`pursuit read failed: ${pErr.message}`, 2);
  const pipelineIds = (pursuits ?? []).map((p: { id: string }) => p.id);
  const { data: docs, error: dErr } = pipelineIds.length
    ? await db.from('pursuit_documents')
      .select('pipeline_id, extracted_text').eq('doc_kind', 'solicitation').not('extracted_text', 'is', null)
      .in('pipeline_id', pipelineIds)
      .order('extracted_at', { ascending: false }).limit(n)
    : { data: [], error: null };
  if (dErr) stop(`document read failed: ${dErr.message}`, 2);
  if (!docs?.length) console.log('bid gates: the listed accounts have no extracted solicitation documents on their pursuits');

  const half = Math.ceil(n / 2);
  const naics = picked.profile.naics_codes ?? [];
  const { data: inNaics, error: o1 } = await db.from('sam_opportunities').select('*')
    .eq('active', true).not('description', 'is', null).in('naics_code', naics).order('posted_date', { ascending: false }).limit(half);
  const { data: recent, error: o2 } = await db.from('sam_opportunities').select('*')
    .eq('active', true).not('description', 'is', null).order('posted_date', { ascending: false }).limit(n * 2);
  if (o1 || o2) stop(`opportunity read failed: ${(o1 ?? o2)!.message}`, 2);
  const seen = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const opps = [...(inNaics ?? []), ...(recent ?? [])].filter((o: any) => !seen.has(o.notice_id) && !!seen.add(o.notice_id)).slice(0, n);

  // ── One provider, observed on the wire ──
  for (const k of ['GROQ_API_KEY', 'GROK_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_CHAIN']) delete process.env[k];
  let observed: CallRecord[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!target.includes('api.openai.com/v1/chat/completions')) return realFetch(input, init);
    let body: unknown = null;
    try { body = JSON.parse(String(init?.body)); } catch { /* recorded as unknown ceiling */ }
    try {
      const res = await realFetch(input, init);
      const json = await res.clone().json().catch(() => null);
      observed.push(callRecord(body, res.status, json));
      return res;
    } catch (e) {
      observed.push(callRecord(body, 0, null));
      throw e;
    }
  }) as typeof fetch;
  const { callLLM } = await import('../src/lib/llm/call-llm');

  /** One call: the text (null on failure or a wrong model) and its wire record. */
  const run = async (model: string, system: string, user: string, call: { maxTokens: number; temperature: number }) => {
    observed = [];
    let text: string | null = null;
    try {
      const r = await callLLM({ system, user, json: true, maxTokens: call.maxTokens, temperature: call.temperature, job: 'reasoning', openaiModel: model, tool: 'eval_bid_models' });
      text = r.model === model ? r.text : null;
    } catch { /* counted below */ }
    const rec: CallRecord = observed.length === 1 && observed[0].model === model
      ? { ...observed[0], failed: observed[0].failed || text === null && observed[0].finish !== 'length' }
      : { model, ceiling: observed[0]?.ceiling ?? null, completionTokens: null, finish: null, failed: true };
    return { text, rec };
  };

  // ── Bid gates ──
  const gateCalls: Record<string, CallRecord[]> = {};
  const gateStats: Record<string, { valid: number; failed: number; gates: number }> = {};
  for (const m of models) { gateCalls[m] = []; gateStats[m] = { valid: 0, failed: 0, gates: 0 }; }
  const gateRows: Array<Record<string, unknown>> = [];
  for (const d of docs ?? []) {
    const row: Record<string, unknown> = { pipeline_id: d.pipeline_id };
    for (const m of models) {
      const { text, rec } = await run(m, BID_GATES_DERIVE_PROMPT, String(d.extracted_text).slice(0, BID_GATES_CALL.maxInputChars), BID_GATES_CALL);
      gateCalls[m].push(rec);
      if (text === null) { gateStats[m].failed += 1; row[m] = null; continue; }
      const list = parseGates(text);
      if (list) { gateStats[m].valid += 1; gateStats[m].gates += list.length; }
      row[m] = list ?? { invalid: text.slice(0, 300) };
    }
    gateRows.push(row);
  }

  // ── Bid/no-bid ──
  const bnbCalls: Record<string, CallRecord[]> = {};
  const bnbStats: Record<string, { valid: number; failed: number }> = {};
  for (const m of models) { bnbCalls[m] = []; bnbStats[m] = { valid: 0, failed: 0 }; }
  const verdicts: Array<Record<string, Verdict | null>> = [];
  const bnbRows: Array<Record<string, unknown>> = [];
  for (const o of opps) {
    const prompt = buildBidNoBidPrompt(o, profile, [], '');
    const row: Record<string, unknown> = { notice_id: o.notice_id, in_profile_naics: naics.includes(o.naics_code) };
    const v: Record<string, Verdict | null> = {};
    for (const m of models) {
      const { text, rec } = await run(m, BID_NO_BID_SYSTEM, prompt, BID_NO_BID_CALL);
      bnbCalls[m].push(rec);
      if (text === null) bnbStats[m].failed += 1;
      const out = text ? parseAnalystJson(text) : null;
      if (out) bnbStats[m].valid += 1;
      v[m] = out ? { recommendation: out.recommendation, score: out.score } : null;
      row[m] = out ?? (text ? { invalid: text.slice(0, 300) } : null);
    }
    verdicts.push(v);
    bnbRows.push(row);
  }
  globalThis.fetch = realFetch;

  // ── Report ──
  let clean = true;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');
  console.log(`\nbid gates (proposalBidGates) on ${docs?.length ?? 0} solicitation(s):`);
  for (const m of models) {
    const s = gateStats[m];
    const lo = longestOutput(gateCalls[m], BID_GATES_CALL.maxTokens);
    clean &&= lo.ok;
    console.log(`  ${m}: valid ${s.valid}/${gateCalls[m].length} (${pct(s.valid, gateCalls[m].length)}), failed ${s.failed}, gates returned ${s.gates}`);
    console.log(`    ${lo.line}`);
  }
  console.log(`\nbid/no-bid (bidNoBid) on ${opps.length} opportunit(ies), ${opps.filter((o) => naics.includes(o.naics_code)).length} in the profile's NAICS; agreement vs ${models[0]}:`);
  for (const m of models) {
    const s = bnbStats[m];
    const a = agreementWithBaseline(verdicts, models[0], m);
    const lo = longestOutput(bnbCalls[m], BID_NO_BID_CALL.maxTokens);
    clean &&= lo.ok;
    const recs = ['pursue', 'watch', 'skip'].map((r) => `${r} ${verdicts.filter((v) => v[m]?.recommendation === r).length}`).join(' / ');
    console.log(`  ${m}: valid ${s.valid}/${bnbCalls[m].length} (${pct(s.valid, bnbCalls[m].length)}), failed ${s.failed}, ${recs}, same recommendation ${a.same}/${a.compared}, mean |score diff| ${a.meanAbsScoreDiff === null ? '-' : a.meanAbsScoreDiff.toFixed(1)}`);
    console.log(`    ${lo.line}`);
  }
  writeFileSync(outPath, JSON.stringify({ models, profile_account: `account_${picked.index}`, gates: gateRows, bid_no_bid: bnbRows }, null, 2));
  console.log(`\nside-by-side outputs: ${outPath}`);
  process.exit(clean ? 0 : 1);
}

main().catch((e) => { console.error('failed:', (e as Error).message); process.exit(1); });
