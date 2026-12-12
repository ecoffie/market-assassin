/**
 * Before/after for the weekly-briefing model swap (gpt-4o-mini -> gpt-6-luna on the OpenAI slot).
 *
 * Generates the weekly briefing for each given account with the REAL generator (generateWeeklyBriefing, which builds
 * the prompt from that account's profile and data and returns the briefing without sending or storing it). The model
 * is chosen by BRIEFING_WEEKLY_PRIMARY_MODEL. The briefing router reads that variable when it loads, so run the
 * script ONCE PER MODEL and compare the two output files. Only the OpenAI provider is left funded, so a failed call
 * shows up as a failure, never as another provider's briefing.
 *
 * Writes: nothing to product tables; the briefing router records its own cost rows in llm_usage_log
 * (tool briefing_generate). Accounts: pass internal or test accounts only (no customer emails in shared output).
 *
 * Usage (needs OPENAI_API_KEY + Supabase read access in .env.local):
 *   BRIEFING_WEEKLY_PRIMARY_MODEL=gpt-4o-mini npx tsx --env-file=.env.local scripts/eval-weekly-briefing-model.mts --emails a@x,b@y --out weekly-4o-mini.json
 *   BRIEFING_WEEKLY_PRIMARY_MODEL=gpt-6-luna  npx tsx --env-file=.env.local scripts/eval-weekly-briefing-model.mts --emails a@x,b@y --out weekly-luna.json
 */
import { writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const emails = (arg('--emails') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const outPath = arg('--out') ?? 'weekly-briefing-eval.json';

async function main() {
  if (!emails.length || !process.env.OPENAI_API_KEY) {
    console.error('usage: BRIEFING_WEEKLY_PRIMARY_MODEL=<model> ... --emails a@x,b@y [--out file] (needs OPENAI_API_KEY)');
    process.exit(2);
  }
  for (const k of ['GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'BRIEFING_ANTHROPIC_API_KEY']) delete process.env[k];
  const model = process.env.BRIEFING_WEEKLY_PRIMARY_MODEL || '(code default)';
  // Imported after the env is final: the router resolves its routes at load.
  const { generateWeeklyBriefing } = await import('../src/lib/briefings/delivery/weekly-briefing-generator');
  const rows: Array<Record<string, unknown>> = [];
  let ok = 0;
  for (const [i, email] of emails.entries()) {
    const started = Date.now();
    try {
      const b = await generateWeeklyBriefing(email);
      if (b) ok += 1;
      rows.push({
        account: `account_${i + 1}`,
        generated: !!b,
        opportunities: b?.opportunities.length ?? 0,
        teaming_plays: b?.teamingPlays.length ?? 0,
        ms: Date.now() - started,
        briefing: b,
      });
      console.log(`account_${i + 1}: ${b ? `${b.opportunities.length} opps, ${b.teamingPlays.length} plays` : 'no briefing'} in ${Date.now() - started}ms`);
    } catch (e) {
      rows.push({ account: `account_${i + 1}`, generated: false, error: (e as Error).message.slice(0, 300) });
      console.log(`account_${i + 1}: failed: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  console.log(`model ${model}: ${ok}/${emails.length} briefings generated (read each in ${outPath}; the log line "Generated via" names the model that answered)`);
  writeFileSync(outPath, JSON.stringify({ model, rows }, null, 2));
}

main().catch((e) => { console.error('failed:', (e as Error).message); process.exit(1); });
