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
 *    --set postcutoff reads out/replay-postcutoff.json + labels-postcutoff-all.json (T4 post-cutoff v3, 58 verified; the v2 SCORED set)
 *    --set 109        reads out/replay-109.json + followon-labels-109.json (development; v2 rules tuned here only)
 *    --set holdout    reads out/replay-holdout.json + labels-holdout.json (SEEN: v1 failed its mark here and the failures were inspected)
 *    --redecide <f>   re-applies the current rules (incl. the v2 award check) to stored answers; no model call, no spend.
 *    --dry         lists the cases and prompts, makes no model call, spends nothing.
 *
 * Budget: --budget-usd is required (> 0). The OpenRouter key's usage is read before the run and before every call;
 * a call starts only while spend since the start is under the budget (web-plugin fees included, since the key delta
 * counts them). If the usage cannot be read, the run refuses to start. Calls already in flight can overshoot by at
 * most `concurrency` calls.
 *
 * Pass mark (registered before each run): NO wrong "kept" and >= 80% of decisive calls right. v1: held-out, FAILED (1 wrong kept).
 * v2: scored on post-cutoff (neither the finder nor the web step tuned on it); held-out reported as "seen".
 *
 * Writes out/web-fallback/<set>-<model>.json: per case finder outcome, fallback result, label, grade; summary; spend.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { normPiid, sameCompany } from '../../src/lib/evals/incumbent/followon-find';
import { decideFromAnswer, usaspendingAwardLookup, verifyNamedAward, webFallbackForUnknown, webFallbackPrompt, type AwardLookup, type FinderOutcome, type WebFallbackResult } from '../../src/lib/recompete/followon-web-fallback';
import type { FindAnswer } from '../../src/lib/evals/incumbent/followon-find';
import type { FollowOnParentRecord } from '../../src/lib/recompete/followon-match';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, 'out');
const argv = process.argv.slice(2);
const argOf = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const DRY = argv.includes('--dry');
// --redecide <file>: re-apply the CURRENT decision rules (incl. the v2 USAspending award check) to stored model answers,
// [{piid, answer}] or a previous output file of this script. No model call, no spend.
const REDECIDE = argOf('redecide');

const SETS: Record<string, { replay: string; labels: string }> = {
  holdout: { replay: 'replay-holdout.json', labels: 'labels-holdout.json' },
  '109': { replay: 'replay-109.json', labels: 'followon-labels-109.json' },
  // T4 post-cutoff v3: 58 verified cases (follow-ons signed on/after 2026-07-01). The v2 scored set: neither the finder nor the
  // web step was tuned on it (#3152 smoke-checked the finder on 22 pilot cases; the T4 web arm scored the same prompt once).
  postcutoff: { replay: 'replay-postcutoff.json', labels: 'labels-postcutoff-all.json' },
};
const setName = argOf('set') ?? 'holdout';
const set = SETS[setName];
if (!set) throw new Error(`--set must be one of ${Object.keys(SETS).join(', ')}`);
const budget = Number(argOf('budget-usd'));
if (!DRY && !REDECIDE && !(budget > 0)) throw new Error('--budget-usd <USD> is required (> 0) for a paid run; use --dry to list cases for free');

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

// Award lookups (v2 check) go to public USAspending, cached in out/ so re-runs check the same records.
// The cache is versioned with the lookup, and "not found" is never cached: a cache filled by an older lookup (contracts only,
// before IDVs were searched) once replayed stale misses and made two sessions' re-decides disagree (12 vs 14 right on 109).
const LOOKUP_VERSION = 'usaspending-award-lookup-v2-contracts+idvs';
const lookupCachePath = join(OUT, `web-fallback-award-cache.${LOOKUP_VERSION}.json`);
const lookupCache: Record<string, unknown> = existsSync(lookupCachePath) ? JSON.parse(readFileSync(lookupCachePath, 'utf8')) : {};
for (const k of Object.keys(lookupCache)) if (lookupCache[k] == null) delete lookupCache[k];
const liveLookup = usaspendingAwardLookup();
const lookup: AwardLookup = async (piid) => {
  if (!(piid in lookupCache)) {
    let last: unknown;
    let found: Awaited<ReturnType<AwardLookup>> = null;
    for (let i = 0; i < 3; i++) { try { found = await liveLookup(piid); last = null; break; } catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500)); } }
    if (last) throw last;
    if (found === null) return null; // not cached: a miss is re-checked next run
    lookupCache[piid] = found;
    writeFileSync(lookupCachePath, JSON.stringify(lookupCache));
  }
  return lookupCache[piid] as Awaited<ReturnType<AwardLookup>>;
};

if (DRY) {
  for (const c of cases) {
    const p = replay.parents[c.piid] as FollowOnParentRecord;
    console.log(`\n--- ${c.piid} [label ${c.label}, finder ${c.outcome}]\n${webFallbackPrompt(p).user}`);
  }
  console.log(`\nDRY: ${cases.length} cases, model ${model.id}; no calls made.`);
  process.exit(0);
}

if (REDECIDE) {
  const raw = JSON.parse(readFileSync(resolve(REDECIDE), 'utf8'));
  const stored: Array<{ piid: string; answer: FindAnswer | null }> = Array.isArray(raw) ? raw : raw.rows.map((r: any) => ({ piid: r.piid, answer: r.result?.answer ?? null }));
  const byPiid = new Map(stored.map((x) => [x.piid, x.answer]));
  const rs: Row[] = [];
  for (const c of cases) {
    const p = replay.parents[c.piid] as FollowOnParentRecord;
    if (!byPiid.has(c.piid)) { console.log(`  ${c.piid}: no stored answer (skipped)`); continue; }
    const result = await verifyNamedAward(p, decideFromAnswer(p, byPiid.get(c.piid) ?? null), lookup);
    rs.push({ piid: c.piid, label: c.label, finder: c.outcome, result, ...grade(c, result) });
  }
  report(rs, null, 0, `redecide:${REDECIDE}`);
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
      try { result = await webFallbackForUnknown(p, c.outcome as FinderOutcome, openAiCompatibleCaller(model!), lookup); break; } catch (err) {
        if (attempt >= 4 || !RETRYABLE.test((err as Error).message)) { error = (err as Error).message.slice(0, 300); break; }
        await new Promise((ok) => setTimeout(ok, Math.min(60_000, 2_000 * 2 ** attempt)));
      }
    }
    rows[i] = { ...base, result, error, ...grade(c, result) };
    process.stdout.write(result?.outcome === 'unknown' || !result ? '?' : rows[i].grade === 'right' ? '.' : 'X');
  }
}));
// OpenRouter key usage lags the calls by seconds to a minute: poll until it moves (or 90 s), so the spend of record is not $0.
let end = await keyUsage();
for (let t = 0; t < 9 && end - start <= 0 && rows.some((r) => r.result); t++) { await new Promise((r) => setTimeout(r, 10_000)); end = await keyUsage(); }
if (end - start <= 0) console.log('WARNING: key usage did not move after the calls; spend unknown (read the key dashboard), not $0.');
report(rows, stopped, end - start, 'paid');

function report(rows: Row[], stopped: string | null, spent: number, mode: string): void {
  const ran = rows.filter((r) => !r.skipped_budget);
  const decisive = ran.filter((r) => r.grade !== 'unknown');
  const right = decisive.filter((r) => r.grade === 'right').length;
  const lostCalls = ran.filter((r) => r.result?.outcome === 'lost');
  const summary = {
    set: setName, model: model!.id, mode, version: ran.find((r) => r.result)?.result?.version ?? null,
    undecided_by_finder: cases.length, ran: ran.length, skipped_budget: rows.length - ran.length,
    right, wrong: decisive.length - right, still_unknown: ran.length - decisive.length,
    wrong_kept: ran.filter((r) => r.wrong_kept).length,
    decisive_right_rate: decisive.length ? right / decisive.length : null,
    lost_calls: lostCalls.length, lost_calls_naming_labelled_winner: lostCalls.filter((r) => r.winner_named_right).length,
    exact_followon_piid: ran.filter((r) => r.exact_piid).length,
    errors: ran.filter((r) => r.error).length,
    spent_usd: mode === 'paid' && spent <= 0 && ran.some((r) => r.result) ? null : spent, budget_usd: Number.isFinite(budget) ? budget : null, stopped,
  };
  // The registered mark applies to the scored set (post-cutoff for v2). held-out is SEEN since v1 failed on it.
  const pass = setName === 'postcutoff'
    ? { mark: 'no wrong kept AND >= 80% of decisive calls right (post-cutoff undecided cases)', pass: summary.wrong_kept === 0 && (summary.decisive_right_rate ?? 0) >= 0.8 && !stopped }
    : { mark: setName === 'holdout' ? 'held-out is SEEN (v1 failures were inspected): reported, not a pass mark' : 'development set: no pass mark', pass: null };
  const outDir = join(OUT, 'web-fallback');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, `${setName}-${model!.id.replace(/[^a-zA-Z0-9._-]+/g, '_')}${mode === 'paid' ? '' : '-redecide'}.json`);
  writeFileSync(outFile, JSON.stringify({ summary, pass, model, rows, ran_at: new Date().toISOString() }, null, 1) + '\n');
  for (const r of rows) if (r.result && r.result.outcome !== 'unknown' || r.grade === 'wrong') console.log(`  ${r.piid} [${r.label}] ${r.result?.outcome} ${r.result?.followon_piid ?? '-'} ${r.grade}`);
  console.log(`\n${JSON.stringify(summary, null, 1)}\n${JSON.stringify(pass)}\n→ ${outFile}`);
}
