/**
 * Before/after eval for the callLLM openai-slot model swap (gpt-4o-mini -> gpt-6-luna), on the job that is most of
 * its volume: SEO enrichment paragraphs (tool seo_enrich, job extraction; 7,451 calls in the 30 days to 2026-12-12).
 *
 * Reads N active opportunities (read-only select; no seo_summary or seo_enriched_at is written; the only writes are
 * callLLM's own cost rows in llm_usage_log, under tool 'seo_enrich_eval', so the eval's spend is visible), builds the
 * production prompt (buildEnrichPrompt), and calls callLLM once per model with LLM_OPENAI_MODEL set to that model, so
 * the request goes through the real request builder. Grades each paragraph with gradeEnrichment (usable length,
 * invented numbers) and records which provider answered (a fall-through to Groq means the OpenAI model failed).
 *
 * Usage (needs OPENAI_API_KEY and Supabase read access in .env.local; spends roughly N x 2 small calls):
 *   npx tsx --env-file=.env.local scripts/eval-seo-enrich-model.mts --n 40
 *   npx tsx --env-file=.env.local scripts/eval-seo-enrich-model.mts --n 40 --models gpt-4o-mini,gpt-6-luna
 */
import { createClient } from '@supabase/supabase-js';
import { buildEnrichPrompt, ENRICH_SYSTEM, type OppForEnrich } from '../src/lib/seo/enrich';
import { gradeEnrichment } from '../src/lib/seo/enrich-grade';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const n = Math.min(Math.max(Number(arg('--n') ?? 40), 1), 200);
const models = (arg('--models') ?? 'gpt-4o-mini,gpt-6-luna').split(',').map((s) => s.trim()).filter(Boolean);

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !process.env.OPENAI_API_KEY) {
    console.error('needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and OPENAI_API_KEY');
    process.exit(2);
  }
  const db = createClient(url, key);
  const { data, error } = await db
    .from('sam_opportunities')
    .select('notice_id, title, description, sow_text, naics_code, psc_code, department, set_aside_description, notice_type, pop_state')
    .eq('active', true)
    .not('title', 'is', null)
    .order('posted_date', { ascending: false })
    .limit(n);
  if (error) throw new Error(error.message);
  const opps = (data ?? []) as OppForEnrich[];
  console.log(`${opps.length} active opportunities (newest first); models: ${models.join(', ')}`);

  // Only the openai slot answers in this eval: other providers are removed from the chain, so a failure is visible
  // as a failure instead of a silent fall-through.
  for (const k of ['GROQ_API_KEY', 'GROK_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_CHAIN']) delete process.env[k];
  const { callLLM } = await import('../src/lib/llm/call-llm');

  for (const model of models) {
    process.env.LLM_OPENAI_MODEL = model;
    let usable = 0, invented = 0, failed = 0, words = 0, promptTok = 0, outTok = 0;
    const started = Date.now();
    for (const o of opps) {
      const input = buildEnrichPrompt(o);
      try {
        const r = await callLLM({ system: ENRICH_SYSTEM, user: input, job: 'extraction', maxTokens: 160, temperature: 0.3, tool: 'seo_enrich_eval' });
        if (r.model !== model) { failed += 1; continue; }
        const g = gradeEnrichment(r.text, input);
        if (g.usable) usable += 1;
        if (g.inventedNumbers.length) {
          invented += 1;
          console.log(`  [${model}] ${o.notice_id}: invented ${g.inventedNumbers.join(', ')}`);
        }
        words += g.words;
        promptTok += r.usage?.prompt_tokens ?? 0;
        outTok += r.usage?.completion_tokens ?? 0;
      } catch {
        failed += 1;
      }
    }
    const answered = opps.length - failed;
    console.log(`${model}: answered ${answered}/${opps.length}, usable ${usable}, with invented numbers ${invented}, ` +
      `avg words ${answered ? (words / answered).toFixed(0) : '-'}, tokens in/out ${promptTok}/${outTok}, ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}

main().catch((e) => { console.error('failed:', (e as Error).message); process.exit(1); });
