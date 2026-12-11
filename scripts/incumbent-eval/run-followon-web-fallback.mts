/**
 * B2 step 6 eval: does a web-search model settle the follow-on finder's UNKNOWN answers?
 * Costs real money. Public data only. No writes anywhere but out/ (git-ignored).
 *
 * 1. Replay the finder on a label set (public USAspending, cached):
 *      npx tsx scripts/incumbent-eval/replay-followon-matcher.mts --labels labels-holdout.json --replay-out scripts/incumbent-eval/out/replay-holdout.json
 *      npx tsx scripts/incumbent-eval/replay-followon-matcher.mts --labels followon-labels-109.json --replay-out scripts/incumbent-eval/out/replay-109.json
 * 2. Run the fallback on the finder's unknown + incomplete cases only:
 *      NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=... npx tsx scripts/incumbent-eval/run-followon-web-fallback.mts \
 *        --set holdout --budget-usd 5 [--model "sonnet-5.5 + web"] [--concurrency 2] [--dry]
 *    --set holdout reads out/replay-holdout.json + labels-holdout.json (the scored set; pass mark below)
 *    --set 109     reads out/replay-109.json + followon-labels-109.json (development)
 *    --dry         lists the cases and prompts, makes no model call, spends nothing.
 *
 * Budget: --budget-usd is required (> 0). The OpenRouter key's usage is read before the run and before every call;
 * a call starts only while spend since the start is under the budget (web-plugin fees included, since the key delta
 * counts them). If the usage cannot be read, the run refuses to start. Calls already in flight can overshoot by at
 * most `concurrency` calls.
 *
 * Pass mark (proposed before any run, B2 step 6): on held-out unknowns, NO wrong "kept" and >= 80% of decisive calls right.
 *
 * Writes out/web-fallback/<set>-<model>.json: per case finder outcome, fallback result, label, grade; summary; spend.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { normPiid, sameCompany } from '../../src/lib/evals/incumbent/followon-find';
import { webFallbackForUnknown, webFallbackPrompt, type FinderOutcome, type WebFallbackResult } from '../../src/lib/recompete/followon-web-fallback';
import type { FollowOnParentRecord } from '../../src/lib/recompete/followon-match';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, 'out');
const argv = process.argv.slice(2);
const argOf = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const DRY = argv.includes('--dry');

const SETS: Record<string, { replay: string; labels: string }> = {
  holdout: { replay: 'replay-holdout.json', labels: 'labels-holdout.json' },
  '109': { replay: 'replay-109.json', labels: 'followon-labels-109.json' },
};
const setName = argOf('set') ?? 'holdout';
const set = SETS[setName];
if (!set) throw new Error(`--set must be one of ${Object.keys(SETS).join(', ')}`);
const budget = Number(argOf('budget-usd'));
if (!DRY && !(budget > 0)) throw new Error('--budget-usd <USD> is required (> 0) for a paid run; use --dry to list cases for free');

const replayPath = join(OUT, set.replay);
if (!existsSync(replayPath)) throw new Error(`no finder replay at ${replayPath}; run replay-followon-matcher.mts --labels ${set.labels} --replay-out ${replayPath} first`);
const replay = JSON.parse(readFileSync(replayPath, 'utf8'));
if (replay.labels && replay.labels !== set.labels) throw new Error(`${replayPath} was replayed on ${replay.labels}, not ${set.labels}`);
type Label = { outcome: string; followon?: string | null; winner?: string | null };
const labels: Record<string, Label> = JSON.parse(readFileSync(join(HERE, set.labels), 'utf8')).labels;
const finderRows: Array<{ piid: string; label: 'KEPT' | 'LOST'; outcome: FinderOutcome | 'failed' }> = replay.results['new (working tree)'];
if (!finderRows) throw new Error(`${replayPath} has no "new (working tree)" variant`);

const cases = finderRows.filter((r) => r.outcome === 'unknown' || r.outcome === 'incomplete');
const finderCounts = finderRows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.outcome]: (m[r.outcome] ?? 0) + 1 }), {});
console.log(`${setName}: finder on ${finderRows.length} labelled parents: ${JSON.stringify(finderCounts)} → ${cases.length} undecided cases (${cases.filter((c) => c.label === 'LOST').length} labelled LOST)`);

const modelsFile = argOf('models') ?? join(HERE, 'models-web.json');
const modelId = argOf('model') ?? 'sonnet-5.5 + web';
const model: ModelSpec | undefined = (JSON.parse(readFileSync(modelsFile, 'utf8')).models as ModelSpec[]).find((m) => m.id === modelId);
if (!model) throw new Error(`model "${modelId}" not in ${modelsFile}`);
const specErrors = validateModelSpec(model);
if (specErrors.length) throw new Error(specErrors.join('\n'));

if (DRY) {
  for (const c of cases) {
    const p = replay.parents[c.piid] as FollowOnParentRecord;
    console.log(`\n--- ${c.piid} [label ${c.label}, finder ${c.outcome}]\n${webFallbackPrompt(p).user}`);
  }
  console.log(`\nDRY: ${cases.length} cases, model ${model.id}; no calls made.`);
  process.exit(0);
}

async function keyUsage(): Promise<number> {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${process.env[model!.api_key_env ?? 'OPENROUTER_API_KEY'] ?? ''}` } });
      if (r.ok) return Number((await r.json()).data.usage);
    } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 2000));
  }
  throw new Error('cannot read OpenRouter key usage; refusing to run without a spend check');
}

type Grade = 'right' | 'wrong' | 'unknown';
interface Row {
  piid: string; label: 'KEPT' | 'LOST'; finder: string; result: WebFallbackResult | null; error?: string;
  grade: Grade; wrong_kept: boolean; winner_named_right: boolean | null; exact_piid: boolean; skipped_budget?: boolean;
}
function grade(c: (typeof cases)[number], r: WebFallbackResult | null): Omit<Row, 'piid' | 'label' | 'finder' | 'result'> {
  const l = labels[c.piid];
  if (!r || r.outcome === 'unknown') return { grade: 'unknown', wrong_kept: false, winner_named_right: null, exact_piid: false };
  const right = (r.outcome === 'kept') === (c.label === 'KEPT');
  return {
    grade: right ? 'right' : 'wrong',
    wrong_kept: r.outcome === 'kept' && c.label === 'LOST',
    // On a "lost" call: does the named winner match the labelled winner? (null when the call is not "lost".)
    winner_named_right: r.outcome === 'lost' ? (c.label === 'LOST' && sameCompany(r.winner, l.winner ?? null)) : null,
    exact_piid: !!l.followon && normPiid(r.followon_piid) === normPiid(l.followon ?? null),
  };
}

const start = await keyUsage();
console.log(`OpenRouter usage at start $${start.toFixed(4)}; budget $${budget}; model ${model.id}`);
const rows: Row[] = new Array(cases.length);
let next = 0, stopped: string | null = null;
const concurrency = Number(argOf('concurrency') ?? 2);
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up/i;
await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
  while (next < cases.length) {
    const i = next++;
    const c = cases[i];
    const p = replay.parents[c.piid] as FollowOnParentRecord;
    const base = { piid: c.piid, label: c.label, finder: c.outcome };
    const spent = (await keyUsage()) - start;
    if (stopped || spent >= budget) {
      stopped ??= `budget reached ($${spent.toFixed(4)} of $${budget}) before ${c.piid}`;
      rows[i] = { ...base, result: null, skipped_budget: true, ...grade(c, null) };
      continue;
    }
    let result: WebFallbackResult | null = null, error: string | undefined;
    for (let attempt = 0; ; attempt++) {
      try { result = await webFallbackForUnknown(p, c.outcome as FinderOutcome, openAiCompatibleCaller(model!)); break; } catch (err) {
        if (attempt >= 4 || !RETRYABLE.test((err as Error).message)) { error = (err as Error).message.slice(0, 300); break; }
        await new Promise((ok) => setTimeout(ok, Math.min(60_000, 2_000 * 2 ** attempt)));
      }
    }
    rows[i] = { ...base, result, error, ...grade(c, result) };
    process.stdout.write(result?.outcome === 'unknown' || !result ? '?' : rows[i].grade === 'right' ? '.' : 'X');
  }
}));
const end = await keyUsage();

const ran = rows.filter((r) => !r.skipped_budget);
const decisive = ran.filter((r) => r.grade !== 'unknown');
const right = decisive.filter((r) => r.grade === 'right').length;
const lostCalls = ran.filter((r) => r.result?.outcome === 'lost');
const summary = {
  set: setName, model: model.id, undecided_by_finder: cases.length, ran: ran.length, skipped_budget: rows.length - ran.length,
  right, wrong: decisive.length - right, still_unknown: ran.length - decisive.length,
  wrong_kept: ran.filter((r) => r.wrong_kept).length,
  decisive_right_rate: decisive.length ? right / decisive.length : null,
  lost_calls: lostCalls.length, lost_calls_naming_labelled_winner: lostCalls.filter((r) => r.winner_named_right).length,
  exact_followon_piid: ran.filter((r) => r.exact_piid).length,
  errors: ran.filter((r) => r.error).length,
  spent_usd: end - start, budget_usd: budget, stopped,
};
const pass = setName === 'holdout'
  ? { mark: 'no wrong kept AND >= 80% of decisive calls right (held-out unknowns)', pass: summary.wrong_kept === 0 && (summary.decisive_right_rate ?? 0) >= 0.8 && !stopped }
  : { mark: 'development set: no pass mark', pass: null };
const outDir = join(OUT, 'web-fallback');
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `${setName}-${model.id.replace(/[^a-zA-Z0-9._-]+/g, '_')}.json`);
writeFileSync(outFile, JSON.stringify({ summary, pass, model, rows, ran_at: new Date().toISOString() }, null, 1) + '\n');
console.log(`\n${JSON.stringify(summary, null, 1)}\n${JSON.stringify(pass)}\n→ ${outFile}`);
