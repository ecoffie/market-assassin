/**
 * Bid gates + bid/no-bid on the same inputs, per model (GPT-4o retirement, slots 6-7: CALL_SITE_SLOTS.proposalBidGates
 * and CALL_SITE_SLOTS.bidNoBid). Measures; changes no default. Pure rules: src/lib/evals/bid-models.ts.
 *
 * Scored against VERIFIED TRUTH, not against another model. Three arms:
 *   floor      gpt-4o, today's model: "no worse than today", never the answer key (the #3276 eval failed terra on
 *              agreement with gpt-4o, which said skip on 15/15 with an empty profile: agreement is not correctness).
 *   candidate  the OpenAI model(s) that could take the slot.
 *   reference  one Anthropic model (default claude-opus-5-5): the CEILING arm, what is achievable on these inputs. Not
 *              a slot candidate and not the answer key either.
 * The answer key is Eric's gold file. Two runs:
 *   1. --packet <file.md>: writes, per input, its summary and every model's output BLINDED as A/B/C (shuffled per
 *      input; the label -> model mapping goes to the output JSON only) plus a gold template.
 *   2. --gold <file.json>: Eric's verdicts, { "bid:<notice_id>": { "recommendation": "pursue|watch|skip" },
 *      "gates:<pursuit_documents.id>": { "gates": ["<real gating requirement>", ...] } }. The run re-reads exactly
 *      those inputs and scores each model: recommendation accuracy, gate recall (gold gates found: every keyword of
 *      the phrase in a returned gate, case-insensitive) and invented gates (returned gates matching no gold gate),
 *      plus "% of ceiling" = candidate / reference. An input with no gold entry is ungraded, never right or wrong.
 *   Packet and gold hold internal pursuit text and verdicts: both must be outside the repo (it is public).
 *
 * OpenAI arms go through the real callLLM request builder with the route's prompt, system message, maxTokens,
 * temperature and job (src/lib/proposal/bid-gates-prompt.ts, src/lib/analyst/bid-no-bid-prompt.ts), openaiModel = the
 * model under test, every other provider key removed, the request and response observed on the wire (so the ceiling
 * reported is the one sent: callLLM doubles maxTokens for GPT-5/6). The reference arm is sent the way callLLM's Claude
 * path sends a json call: the same system message, prompt (+ its "Respond with ONLY valid JSON." line) and maxTokens;
 * no temperature, which Opus 5.5 rejects; no fallback model. Its identity is read from the response.
 *
 *   bid gates   N most recently extracted solicitation texts (pursuit_documents.extracted_at) on pursuits of the
 *               LISTED internal/test accounts only (~/.config/mindy-evals/bid-models-accounts.txt, untracked; see
 *               src/lib/evals/eval-accounts.ts). With --gold: the gold file's gates:<id> documents instead.
 *   bid/no-bid  N active opportunities (about half in the profile's NAICS, the rest most recent) with the company
 *               profile of the first listed account that has one (printed as account_<n>, never the address). Refuses
 *               to run (exit 2) when no listed account has a profile with NAICS codes. With --gold: the gold file's
 *               bid:<notice_id> opportunities instead. No competitor or predecessor block (the route fetches those
 *               live): the same controlled input for every model.
 *   per task    `longest output: N tokens over K call(s); ceiling C` (or `unknown (...)`): the number #3331's ceilings
 *               entry (src/lib/llm/model-output-ceilings.json) needs before a slot default may change.
 *
 * Database: reads only. Every call's cost goes to llm_usage_log under tool 'eval_bid_models' (callLLM logs the OpenAI
 * arms; this script logs the reference arm).
 * Cost: about models x 2N calls.
 *
 * Usage (needs OPENAI_API_KEY, ANTHROPIC_API_KEY for the reference arm, NEXT_PUBLIC_SUPABASE_URL,
 * SUPABASE_SERVICE_ROLE_KEY and the account file):
 *   npx tsx --env-file=.env.local scripts/eval-bid-models.mts --n 15 --packet ~/.config/mindy-evals/bid-models-packet.md
 *   npx tsx --env-file=.env.local scripts/eval-bid-models.mts --gold ~/.config/mindy-evals/bid-models-gold.json
 * Side-by-side outputs + the blinding go to --out (default: bid-models-eval.json in the OS temp dir, never the repo).
 * Exit codes: 0 every floor/candidate call measured under its ceiling; 1 any such call failed, reported no usage or hit
 *             the ceiling (the reference arm is reported, not gated); 2 bad arguments, gold file or paths, missing
 *             keys, no account list, or no profile (nothing was sent).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import { BID_GATES_DERIVE_PROMPT, BID_GATES_CALL } from '../src/lib/proposal/bid-gates-prompt';
import { buildBidNoBidPrompt, parseAnalystJson, BID_NO_BID_SYSTEM, BID_NO_BID_CALL } from '../src/lib/analyst/bid-no-bid-prompt';
import { loadEvalAccounts } from '../src/lib/evals/eval-accounts';
import { assertOutsideRepo } from '../src/lib/evals/outside-repo';
import { recordLlmUsage, costOf, normalizeUsage } from '../src/lib/llm/usage-cost';
import {
  parseBidModelArgs, pickEvalProfile, callRecord, longestOutput, agreementWithBaseline, parseGates,
  armOf, armLabel, FLOOR_MODEL, anthropicBody, anthropicCallRecord, anthropicText, blindLabels, buildReviewPacket,
  parseGold, scoreGates, scoreRecommendations, pctOfCeiling, openAiArmRecord,
  type CallRecord, type Verdict, type Gold, type PacketInput,
} from '../src/lib/evals/bid-models';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function stop(msg: string, code: number): never {
  console.error(msg);
  process.exit(code);
}

async function main() {
  const args = parseBidModelArgs(process.argv.slice(2));
  if ('error' in args) stop(`${args.error}\nusage: --n <1-60> --models gpt-4o,gpt-6.1-terra,claude-opus-5-5 [--packet review.md] [--gold gold.json] [--out file.json]`, 2);
  const { n, models } = args;
  const outPath = args.out ?? join(tmpdir(), 'bid-models-eval.json');
  for (const [flag, path] of [['--packet', args.packet], ['--gold', args.gold], ['--out', outPath]] as const) {
    if (!path) continue;
    try { assertOutsideRepo(path, REPO, flag); } catch (e) { stop((e as Error).message, 2); }
  }
  let gold: Gold | null = null;
  if (args.gold) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(args.gold, 'utf8'));
    } catch (e) {
      stop(`--gold: cannot read JSON: ${(e as Error).message}`, 2);
    }
    const g = parseGold(raw);
    if ('error' in g) stop(`--gold: ${g.error}`, 2);
    gold = g.gold;
  }
  const reference = models.find((m) => armOf(m) === 'reference') ?? null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !process.env.OPENAI_API_KEY) stop('needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and OPENAI_API_KEY', 2);
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (reference && !anthropicKey) stop(`needs ANTHROPIC_API_KEY for the reference arm ${reference} (or drop it from --models)`, 2);
  let accounts: string[];
  try {
    accounts = loadEvalAccounts('bid-models');
  } catch (e) {
    stop((e as Error).message, 2);
  }
  const db = createClient(url, key);
  const goldIds = (prefix: string) => Object.keys(gold ?? {}).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));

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
  const gateIds = goldIds('gates:');
  const docQuery = () => db.from('pursuit_documents')
    .select('id, pipeline_id, notice_id, filename, extracted_text').eq('doc_kind', 'solicitation').not('extracted_text', 'is', null)
    .in('pipeline_id', pipelineIds);
  const { data: docs, error: dErr } = !pipelineIds.length || (gold && !gateIds.length)
    ? { data: [], error: null }
    : gold ? await docQuery().in('id', gateIds).limit(1000) : await docQuery().order('extracted_at', { ascending: false }).limit(n);
  if (dErr) stop(`document read failed: ${dErr.message}`, 2);
  if (!docs?.length) console.log('bid gates: no extracted solicitation documents on the listed accounts\' pursuits' + (gold ? ' match the gold file' : ''));

  const naics = picked.profile.naics_codes ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let opps: any[];
  if (gold) {
    const bidIds = goldIds('bid:');
    const { data, error } = bidIds.length ? await db.from('sam_opportunities').select('*').in('notice_id', bidIds).limit(1000) : { data: [], error: null };
    if (error) stop(`opportunity read failed: ${error.message}`, 2);
    opps = data ?? [];
  } else {
    const half = Math.ceil(n / 2);
    const { data: inNaics, error: o1 } = await db.from('sam_opportunities').select('*')
      .eq('active', true).not('description', 'is', null).in('naics_code', naics).order('posted_date', { ascending: false }).limit(half);
    const { data: recent, error: o2 } = await db.from('sam_opportunities').select('*')
      .eq('active', true).not('description', 'is', null).order('posted_date', { ascending: false }).limit(n * 2);
    if (o1 || o2) stop(`opportunity read failed: ${(o1 ?? o2)!.message}`, 2);
    const seen = new Set<string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    opps = [...(inNaics ?? []), ...(recent ?? [])].filter((o: any) => !seen.has(o.notice_id) && !!seen.add(o.notice_id)).slice(0, n);
  }

  // ── OpenAI arms: one provider, observed on the wire. Reference arm: its own client, its key kept aside ──
  for (const k of ['GROQ_API_KEY', 'GROK_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_CHAIN']) delete process.env[k];
  const anthropic = reference ? new Anthropic({ apiKey: anthropicKey }) : null;
  let referenceCost = 0;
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

  /** The reference arm: the route's system, prompt and maxTokens, as callLLM's Claude path sends them. */
  const runReference = async (model: string, system: string, user: string, call: { maxTokens: number; temperature: number }) => {
    const body = anthropicBody(model, system, user, call);
    let msg: Anthropic.Message | null = null;
    try { msg = await anthropic!.messages.create(body); } catch { /* counted below */ }
    const rec0 = anthropicCallRecord(body, msg);
    if (msg) {
      await recordLlmUsage({ tool: 'eval_bid_models', job: 'reasoning', provider: 'claude', model: msg.model, usage: msg.usage });
      referenceCost += costOf(msg.model, normalizeUsage(msg.usage));
    }
    const text = msg && rec0.model === model && !rec0.failed && rec0.finish !== 'length' ? anthropicText(msg.content) : null;
    const rec: CallRecord = rec0.model === model ? { ...rec0, failed: rec0.failed || text === null && rec0.finish !== 'length' } : { ...rec0, model, failed: true };
    return { text, rec };
  };

  /** One call: the text (null on failure or a wrong model) and its wire record. */
  const run = async (model: string, system: string, user: string, call: { maxTokens: number; temperature: number }) => {
    if (armOf(model) === 'reference') return runReference(model, system, user, call);
    observed = [];
    let text: string | null = null;
    try {
      const r = await callLLM({ system, user, json: true, maxTokens: call.maxTokens, temperature: call.temperature, job: 'reasoning', openaiModel: model, tool: 'eval_bid_models' });
      text = r.model === model ? r.text : null;
    } catch { /* counted below */ }
    // The model counted is the one OpenAI's response names; any other (or none) fails the call.
    const rec = openAiArmRecord(model, observed, text !== null);
    return { text, rec };
  };

  const packetInputs: PacketInput[] = [];

  // ── Bid gates ──
  const gateCalls: Record<string, CallRecord[]> = {};
  const gateStats: Record<string, { valid: number; failed: number; gates: number }> = {};
  for (const m of models) { gateCalls[m] = []; gateStats[m] = { valid: 0, failed: 0, gates: 0 }; }
  const gateRows: Array<{ id: string; pipeline_id: string; byModel: Record<string, unknown[] | null>; outputs: Record<string, unknown> }> = [];
  for (const d of docs ?? []) {
    const row = { id: `gates:${d.id}`, pipeline_id: d.pipeline_id, byModel: {} as Record<string, unknown[] | null>, outputs: {} as Record<string, unknown> };
    const text0 = String(d.extracted_text);
    for (const m of models) {
      const { text, rec } = await run(m, BID_GATES_DERIVE_PROMPT, text0.slice(0, BID_GATES_CALL.maxInputChars), BID_GATES_CALL);
      gateCalls[m].push(rec);
      if (text === null) { gateStats[m].failed += 1; row.byModel[m] = null; row.outputs[m] = null; continue; }
      const list = parseGates(text);
      if (list) { gateStats[m].valid += 1; gateStats[m].gates += list.length; }
      row.byModel[m] = list;
      row.outputs[m] = list ?? { invalid: text.slice(0, 300) };
    }
    gateRows.push(row);
    packetInputs.push({
      id: row.id, task: 'gates', outputs: row.outputs,
      summary: [`Document: ${d.filename ?? '(unnamed)'} · SAM notice ${d.notice_id ?? '(unknown)'} · ${text0.length} chars extracted`, '',
        'Solicitation (first 3,000 chars; the models saw up to 40,000):', '', '```', text0.slice(0, 3000), '```'].join('\n'),
    });
  }

  // ── Bid/no-bid ──
  const bnbCalls: Record<string, CallRecord[]> = {};
  const bnbStats: Record<string, { valid: number; failed: number }> = {};
  for (const m of models) { bnbCalls[m] = []; bnbStats[m] = { valid: 0, failed: 0 }; }
  const verdicts: Array<Record<string, Verdict | null>> = [];
  const bnbRows: Array<{ id: string; in_profile_naics: boolean; byModel: Record<string, string | null>; outputs: Record<string, unknown> }> = [];
  for (const o of opps) {
    const prompt = buildBidNoBidPrompt(o, profile, [], '');
    const row = { id: `bid:${o.notice_id}`, in_profile_naics: naics.includes(o.naics_code), byModel: {} as Record<string, string | null>, outputs: {} as Record<string, unknown> };
    const v: Record<string, Verdict | null> = {};
    for (const m of models) {
      const { text, rec } = await run(m, BID_NO_BID_SYSTEM, prompt, BID_NO_BID_CALL);
      bnbCalls[m].push(rec);
      if (text === null) bnbStats[m].failed += 1;
      const out = text ? parseAnalystJson(text) : null;
      if (out) bnbStats[m].valid += 1;
      v[m] = out ? { recommendation: out.recommendation, score: out.score } : null;
      row.byModel[m] = out?.recommendation ?? null;
      row.outputs[m] = out ?? (text ? { invalid: text.slice(0, 300) } : null);
    }
    verdicts.push(v);
    bnbRows.push(row);
    const agency = [o.department, o.sub_tier, o.office].filter(Boolean).join(' › ') || '(unknown)';
    packetInputs.push({
      id: row.id, task: 'bid', outputs: row.outputs,
      summary: [`Title: ${o.title || '(untitled)'}`, `Agency: ${agency}`, `Notice type: ${o.notice_type || '(unknown)'} · solicitation ${o.solicitation_number || '(none)'}`,
        `NAICS: ${o.naics_code || '(none)'}${row.in_profile_naics ? ' (in the profile)' : ''} · PSC ${o.psc_code || '(none)'} · set-aside: ${o.set_aside_description || o.set_aside || 'unrestricted'}`,
        `Posted ${o.posted_date || '(unknown)'} · response deadline ${o.response_deadline || '(unknown)'}`, '',
        'Description (first 2,000 chars; the models saw up to 6,000):', '', '```', String(o.description ?? '(no description text on file)').slice(0, 2000), '```'].join('\n'),
    });
  }
  globalThis.fetch = realFetch;

  // ── Report ──
  let clean = true;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');
  const share = (x: number | null) => (x === null ? 'unknown' : `${Math.round(100 * x)}%`);
  const refNote = (m: string) => (armOf(m) === 'reference' ? ' (reference arm, not a slot candidate; thinking tokens count as output)' : '');

  console.log('\n══ PRIMARY: vs gold (verified truth) ══');
  if (!gold) {
    console.log('  not graded against truth: write the packet (--packet <file.md>), record verdicts, then rerun with --gold <file.json>');
  } else {
    const ran = new Set([...gateRows.map((r) => r.id), ...bnbRows.map((r) => r.id)]);
    const missing = Object.keys(gold).filter((id) => !ran.has(id)).length;
    if (missing) console.log(`  ${missing} gold entr(ies) not found among the listed accounts' documents / opportunities: not run, not counted`);
    const recScores = Object.fromEntries(models.map((m) => [m, scoreRecommendations(bnbRows, gold!, m)]));
    const gateScores = Object.fromEntries(models.map((m) => [m, scoreGates(gateRows, gold!, m)]));
    const ofCeiling = (x: number | null, ref: number | null, m: string) => (armOf(m) === 'reference' ? '' : reference ? `; ${share(pctOfCeiling(x, ref))} of ceiling` : '; % of ceiling unknown (no reference arm)');
    console.log(`  bid/no-bid recommendation accuracy on ${bnbRows.length} input(s):`);
    for (const m of models) {
      const s = recScores[m];
      console.log(`    ${armLabel(m)}: ${s.correct}/${s.graded} (${share(s.accuracy)}), ungraded ${s.ungraded}${ofCeiling(s.accuracy, reference ? recScores[reference].accuracy : null, m)}`);
    }
    console.log(`  bid gates on ${gateRows.length} input(s): recall = gold gates found; invented = returned gates matching no gold gate`);
    for (const m of models) {
      const s = gateScores[m];
      console.log(`    ${armLabel(m)}: recall ${s.found}/${s.goldTotal} (${share(s.recall)}), invented ${s.invented} of ${s.returned} returned, graded ${s.graded}, ungraded ${s.ungraded}${ofCeiling(s.recall, reference ? gateScores[reference].recall : null, m)}`);
    }
  }

  console.log(`\n══ SECONDARY: vs ${FLOOR_MODEL} (no-worse-than-today; agreement is not correctness) ══`);
  const hasFloor = models.includes(FLOOR_MODEL);
  console.log(`bid gates (proposalBidGates) on ${docs?.length ?? 0} solicitation(s):`);
  for (const m of models) {
    const s = gateStats[m];
    const lo = longestOutput(gateCalls[m], BID_GATES_CALL.maxTokens);
    if (armOf(m) !== 'reference') clean &&= lo.ok;
    console.log(`  ${armLabel(m)}: valid ${s.valid}/${gateCalls[m].length} (${pct(s.valid, gateCalls[m].length)}), failed ${s.failed}, gates returned ${s.gates}`);
    console.log(`    ${lo.line}${refNote(m)}`);
  }
  console.log(`bid/no-bid (bidNoBid) on ${opps.length} opportunit(ies), ${opps.filter((o) => naics.includes(o.naics_code)).length} in the profile's NAICS:`);
  for (const m of models) {
    const s = bnbStats[m];
    const lo = longestOutput(bnbCalls[m], BID_NO_BID_CALL.maxTokens);
    if (armOf(m) !== 'reference') clean &&= lo.ok;
    const recs = ['pursue', 'watch', 'skip'].map((r) => `${r} ${verdicts.filter((v) => v[m]?.recommendation === r).length}`).join(' / ');
    let vsFloor = `vs ${FLOOR_MODEL}: unknown (no ${FLOOR_MODEL} arm in --models)`;
    if (hasFloor && m !== FLOOR_MODEL) {
      const a = agreementWithBaseline(verdicts, FLOOR_MODEL, m);
      vsFloor = `vs ${FLOOR_MODEL}: same recommendation ${a.same}/${a.compared}, mean |score diff| ${a.meanAbsScoreDiff === null ? '-' : a.meanAbsScoreDiff.toFixed(1)}`;
    }
    console.log(`  ${armLabel(m)}: valid ${s.valid}/${bnbCalls[m].length} (${pct(s.valid, bnbCalls[m].length)}), failed ${s.failed}, ${recs}${m === FLOOR_MODEL ? '' : `, ${vsFloor}`}`);
    console.log(`    ${lo.line}${refNote(m)}`);
  }
  if (reference) console.log(`\nreference arm ${reference}: est. cost $${referenceCost.toFixed(4)} (logged to llm_usage_log as eval_bid_models)`);

  const blinding = Object.fromEntries(packetInputs.map((i) => [i.id, blindLabels(models)]));
  if (args.packet) {
    const header = `Company profile (bid/no-bid inputs): business type ${profile.business_type || 'not set'}; NAICS ${naics.join(', ') || 'not set'}; set-asides ${(profile.set_aside_preferences ?? []).join(', ') || 'not set'}; target agencies ${(profile.agencies ?? []).join(', ') || 'not set'}.`;
    writeFileSync(args.packet, buildReviewPacket(packetInputs, blinding, header));
    console.log(`review packet (models blinded; mapping in ${outPath}): ${args.packet}`);
  }
  writeFileSync(outPath, JSON.stringify({
    models, arms: Object.fromEntries(models.map((m) => [m, armOf(m)])), profile_account: `account_${picked.index}`,
    blinding, gold_file: args.gold, gates: gateRows, bid_no_bid: bnbRows,
    // Wire records per model, in input order: served model, ceiling sent, output tokens, finish reason. Numbers only.
    calls: { bid_gates: gateCalls, bid_no_bid: bnbCalls },
  }, null, 2));
  console.log(`side-by-side outputs + blinding: ${outPath}`);
  // exitCode, not process.exit(): callLLM logs each OpenAI call's usage fire-and-forget, and an explicit exit would
  // drop the inserts still in flight. Node exits once they settle.
  process.exitCode = clean ? 0 : 1;
}

main().catch((e) => { console.error('failed:', (e as Error).message); process.exit(1); });
