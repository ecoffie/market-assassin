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
 * (tool briefing_generate).
 *
 * Accounts (Eric, 2026-12-12): internal govcongiants.com accounts or support test accounts only, NEVER customers.
 * They are read from a LOCAL, UNTRACKED file, ~/.config/mindy-evals/weekly-briefing-accounts.txt (one address per
 * line; a non-internal support test account is marked "# support-test"), never from the command line, so no address
 * reaches shell history, logs, PRs or chat. The output names accounts account_1, account_2, ... only.
 *
 * Usage (needs OPENAI_API_KEY + Supabase read access in .env.local):
 *   BRIEFING_WEEKLY_PRIMARY_MODEL=gpt-4o-mini npx tsx --env-file=.env.local scripts/eval-weekly-briefing-model.mts --out weekly-4o-mini.json
 *   BRIEFING_WEEKLY_PRIMARY_MODEL=gpt-6-luna  npx tsx --env-file=.env.local scripts/eval-weekly-briefing-model.mts --out weekly-luna.json
 */
import { writeFileSync } from 'node:fs';
import { loadEvalAccounts } from '../src/lib/evals/eval-accounts';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const outPath = arg('--out') ?? 'weekly-briefing-eval.json';

async function main() {
  if (argv.includes('--emails')) {
    console.error('--emails is no longer accepted: list the accounts in ~/.config/mindy-evals/weekly-briefing-accounts.txt');
    process.exit(2);
  }
  if (!process.env.OPENAI_API_KEY) {
    console.error('usage: BRIEFING_WEEKLY_PRIMARY_MODEL=<model> ... [--out file] (needs OPENAI_API_KEY)');
    process.exit(2);
  }
  let emails: string[];
  try {
    emails = loadEvalAccounts('weekly-briefing');
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  // The product generator logs the address it works on ("Generating for <email>"). Everything this run prints goes
  // through a redactor that replaces each listed address with its account_<n> label, so no address reaches a log.
  const labels = new Map(emails.map((e, i) => [e, `account_${i + 1}`]));
  const redact = (v: unknown) => (typeof v === 'string' ? [...labels].reduce((s, [e, l]) => s.split(e).join(l), v) : v);
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...a: unknown[]) => orig(...a.map(redact));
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
        // The briefing's id and userId carry the address: replaced, so the output file holds no address.
        briefing: b ? { ...b, id: `weekly-account_${i + 1}`, userId: `account_${i + 1}` } : null,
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
