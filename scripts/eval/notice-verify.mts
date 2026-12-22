/**
 * Notice verify runner (docs/benchmarks/notice-verify/README.md; skill: .cursor/skills/notice-verify/SKILL.md).
 *
 *   Offline, saved replies:  npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --job <job> --answers <dir> [--model <name>]
 *   Live (paid):             npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --job <job> --models <specs.json> --out <dir> [--reconcile-generations]
 *   Print prompts only:      ... --dry-run
 *
 * `--job` is the caller's job name, one of ask | extract | matrix | draft | bakeoff (a bake-off runs one model at a
 * time and gets no fixtures of its own). It goes on every row; the prompt and the checker never see it.
 * A run counts only through recordRun: a graded run with no cost is not a result, so it is reported as an error and
 * the exit code is 1. A saved reply (--answers) has no cost, so offline mode checks replies but records no result.
 *
 * `--fixtures <dir>` defaults to src/lib/chat/eval/notice-verify-fixtures (the one frozen fixture location). `--only id1,id2` limits the fixtures.
 * Offline mode reads <answers>/<fixture_id>.json (the raw model reply) and writes no usage row.
 * Live mode builds one llm_usage_log row per call (tool eval_notice_verify, job notice_verify:<job>:<fixture>:<result>) and
 * APPENDS IT TO <out>/llm_usage_log.jsonl by default: the database in .env.local is production, and a production write
 * needs Eric's explicit approval. `--log-db` also inserts the row into llm_usage_log in the env's Supabase; use it only
 * with that approval, or with env pointed at a test database. It also writes <out>/<job>/<model>/<fixture_id>.json (row
 * + reply) and <out>/<job>/<model>/replies/<fixture_id>.json (the raw reply, for --answers).
 * Exit 0 = every run passed with a known cost, 1 = a fail, an ungraded run or an unknown cost, 2 = usage or fixture error.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkAnswer, fixtureProblems, isJob, JOBS, MIN_NOTICES_FOR_RATE, parseAnswer, reconcileSpend, recordRun, renderNoticePrompt,
  summarize, usageLogRow, type FixtureFile, type Job, type NoticeCheckResult as CheckResult, type RunRow, type SpendReconciliation,
} from '../../src/lib/chat/eval/notice-verify';
import {
  isOpenRouterBaseUrl, openAiCompatibleCaller, readOpenRouterGenerationCost, validateModelSpec, type ModelSpec,
} from '../../src/lib/evals/extraction/model-client';
import { createClient } from '@supabase/supabase-js';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);
const usage = (msg: string): never => { console.error(msg); process.exit(2); };

const fixtureDir = arg('fixtures') ?? 'src/lib/chat/eval/notice-verify-fixtures';
const only = arg('only')?.split(',').filter(Boolean);
const fixtures: FixtureFile[] = readdirSync(fixtureDir).filter((f) => f.endsWith('.json')).sort().map((f) => {
  const fx = JSON.parse(readFileSync(join(fixtureDir, f), 'utf8')) as FixtureFile;
  const problems = fixtureProblems(fx);
  if (problems.length) usage(`${f}: fixture is wrong, the run does not count:\n  - ${problems.join('\n  - ')}`);
  if (`${fx.id}.json` !== f) usage(`${f}: file name must be <id>.json (id ${fx.id})`);
  return fx;
}).filter((fx) => !only || only.includes(fx.id));
if (!fixtures.length) usage(`no fixtures in ${fixtureDir}${only ? ` matching ${only.join(',')}` : ''}`);

if (flag('dry-run')) {
  for (const fx of fixtures) console.log(`=== ${fx.id}\n${renderNoticePrompt(fx.notice_text)}\n`);
  process.exit(0);
}

const jobArg = arg('job');
if (!isJob(jobArg)) usage(`--job must be one of ${JOBS.join(' | ')} (the caller's job name)`);
const job = jobArg as Job;

type ReportedCost = Pick<RunRow, 'cost_usd' | 'cost_source' | 'generation_id' | 'input_tokens' | 'output_tokens'>;

/** A graded run counts only through recordRun: with no cost it is not a result (Eric v2), so it becomes an error. */
const graded = (model: string, fx: FixtureFile, check: CheckResult, reported: ReportedCost): RunRow => {
  // A cost that is not a finite number of USD, 0 or more, is unknown: it never enters the row or a sum.
  const validCost = typeof reported.cost_usd === 'number' && Number.isFinite(reported.cost_usd) && reported.cost_usd >= 0;
  const cost: ReportedCost = validCost ? reported : { ...reported, cost_usd: null, cost_source: undefined };
  try {
    recordRun(job, model, fx.id, check.pass, cost.cost_usd);
    return { job, model, fixture_id: fx.id, ...cost, pass: check.pass, check };
  } catch (e) {
    return { job, model, fixture_id: fx.id, ...cost, pass: null, check, error: `${(e as Error).message} (checker: ${check.pass ? 'pass' : 'fail'})` };
  }
};
const NO_COST: ReportedCost = { cost_usd: null, input_tokens: null, output_tokens: null };
/** Output tokens each call asks for, unless the model's spec sets its own `max_tokens`. */
const DEFAULT_MAX_TOKENS = 4000;

const rows: RunRow[] = [];
let reconciliation: SpendReconciliation | null = null;
const answersDir = arg('answers');
const modelsFile = arg('models');
if (!!answersDir === !!modelsFile) usage('pass exactly one of --answers <dir> or --models <specs.json>');

if (answersDir) {
  const model = arg('model') ?? 'saved';
  for (const fx of fixtures) {
    const file = join(answersDir, `${fx.id}.json`);
    if (!existsSync(file)) { rows.push({ job, model, fixture_id: fx.id, pass: null, ...NO_COST, error: 'no saved reply' }); continue; }
    const parsed = parseAnswer(readFileSync(file, 'utf8'));
    if (!parsed.ok) { rows.push({ job, model, fixture_id: fx.id, pass: null, ...NO_COST, error: parsed.error }); continue; }
    // A saved reply carries no cost: it is checked, and recordRun refuses it as a result.
    rows.push(graded(model, fx, checkAnswer(fx, parsed.answer), NO_COST));
  }
} else {
  const out = arg('out') ?? usage('--out <dir> is required with --models');
  const logDb = flag('log-db');
  const forceReconcile = flag('reconcile-generations');
  // Everything that can fail is checked BEFORE the first paid call (Neon on #3552).
  const makeDb = () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return usage('--log-db needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
    console.error('--log-db: inserting usage rows into llm_usage_log at NEXT_PUBLIC_SUPABASE_URL. That is production unless env says otherwise; it needs Eric\'s approval.');
    return createClient(url, key);
  };
  const db = logDb ? makeDb() : null;
  // A bare array of ModelSpec, or the repo's shared model files' shape { note, models: [...] }
  // (e.g. scripts/extraction-eval/models-openrouter.json), so no second model list is needed.
  const rawSpecs = JSON.parse(readFileSync(modelsFile!, 'utf8')) as ModelSpec[] | { models?: ModelSpec[] };
  const specs = (Array.isArray(rawSpecs) ? rawSpecs : rawSpecs?.models) as ModelSpec[];
  if (!Array.isArray(specs) || !specs.length) usage(`${modelsFile}: no model specs`);
  const errs = specs.flatMap(validateModelSpec);
  if (errs.length) usage(errs.join('\n'));
  const callers = specs.map((spec) => {
    try { return { spec, ...openAiCompatibleCaller(spec) }; } catch (e) { return usage((e as Error).message); }
  });
  const callSpecs: ModelSpec[] = [];
  for (const { spec, call, stats } of callers) {
    const dir = join(out, job, spec.id.replace(/[^\w.-]+/g, '_'));
    mkdirSync(join(dir, 'replies'), { recursive: true });
    for (const fx of fixtures) {
      let row: RunRow | undefined;
      let text = '';
      let callError: string | undefined;
      const limit = spec.max_tokens ?? DEFAULT_MAX_TOKENS;
      const beforeStats = stats.length;
      try {
        text = (await call({ system: '', user: renderNoticePrompt(fx.notice_text), maxTokens: limit, temperature: 0 })).text;
      } catch (e) {
        callError = (e as Error).message.slice(0, 300);
      }
      const stat = stats.length > beforeStats ? stats[stats.length - 1] : undefined;
      const cost: ReportedCost = stat
        ? {
            cost_usd: stat.cost_usd,
            ...(stat.cost_source ? { cost_source: stat.cost_source } : {}),
            ...(stat.generation_id ? { generation_id: stat.generation_id } : {}),
            input_tokens: stat.input_tokens,
            output_tokens: stat.output_tokens,
          }
        : NO_COST;
      // A reply the provider cut off at the output limit is not the model's answer: ungraded, never a pass or a fail,
      // and named as a cut-off so it is not mistaken for a model that cannot write JSON. That includes a reasoning model
      // that spent the whole limit and returned no content (the client throws, but the stat keeps the spent cost).
      if (stat?.cut_off) {
        row = { job, model: spec.id, fixture_id: fx.id, ...cost, pass: null, error: `cut off at the output limit (${limit} tokens) ${text ? 'before the reply finished' : 'with no reply'}` };
      } else if (callError) {
        row = { job, model: spec.id, fixture_id: fx.id, ...cost, pass: null, error: callError };
      } else if (text) {
        const parsed = parseAnswer(text);
        if (parsed.ok) row = graded(spec.id, fx, checkAnswer(fx, parsed.answer), cost);
        else row = { job, model: spec.id, fixture_id: fx.id, ...cost, pass: null, error: parsed.error };
      }
      row ??= { job, model: spec.id, fixture_id: fx.id, ...cost, pass: null, error: 'no reply' };
      // Local artifacts first, so a database error can never lose a paid reply.
      rows.push(row);
      callSpecs.push(spec);
      writeFileSync(join(dir, `${fx.id}.json`), JSON.stringify({ ...row, reply: text }, null, 2));
      // The raw reply alone, readable by --answers <dir>/replies.
      if (text) writeFileSync(join(dir, 'replies', `${fx.id}.json`), text);
      const logRow = usageLogRow(row, spec.id.split('/')[0], new Date().toISOString());
      appendFileSync(join(out, 'llm_usage_log.jsonl'), `${JSON.stringify(logRow)}\n`);
      if (db) {
        try {
          const { error } = await db.from('llm_usage_log').insert(logRow);
          if (error) console.error(`llm_usage_log insert failed for ${fx.id}: ${error.message} (row kept in llm_usage_log.jsonl)`);
        } catch (e) {
          console.error(`llm_usage_log insert threw for ${fx.id}: ${(e as Error).message} (row kept in llm_usage_log.jsonl)`);
        }
      }
    }
  }
  const checks: Array<{ billed_cost_usd: number | null; provider_name?: string; error?: string }> = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const spec = callSpecs[i];
    if (!forceReconcile && !isOpenRouterBaseUrl(spec.base_url)) {
      checks.push({ billed_cost_usd: null, error: 'non-OpenRouter endpoint' });
    } else if (!r.generation_id) {
      checks.push({ billed_cost_usd: null, error: 'missing generation_id' });
    } else {
      const apiKey = spec.api_key_env ? process.env[spec.api_key_env] : undefined;
      const g = await readOpenRouterGenerationCost(spec.base_url, r.generation_id, apiKey);
      checks.push(g.total_cost_usd !== null
        ? { billed_cost_usd: g.total_cost_usd, ...(g.provider_name ? { provider_name: g.provider_name } : {}) }
        : { billed_cost_usd: null, error: g.error });
    }
  }
  reconciliation = reconcileSpend(rows, checks);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'spend-reconciliation.json'), `${JSON.stringify(reconciliation, null, 2)}\n`);
}

for (const r of rows) {
  const why = r.error ?? (r.check && !r.check.pass ? JSON.stringify({ missingQuote: r.check.missingQuote, invented: r.check.invented, filled: r.check.filled }) : '');
  console.log(`${r.job}\t${r.model}\t${r.fixture_id}\t${r.pass === null ? 'ERROR' : r.pass ? 'pass' : 'FAIL'}\t${r.cost_usd ?? 'cost unknown'}\t${why}`);
}
for (const s of summarize(rows)) {
  const rate = s.pass_rate === null ? `no percentage until ${MIN_NOTICES_FOR_RATE} notices` : `${(s.pass_rate * 100).toFixed(1)}%`;
  console.log(`${s.model}: ${s.passes} pass, ${s.fails} fail on ${s.notices} notice(s) with known cost; ${s.errors} ungraded; ${s.no_cost} with no cost (not counted); ${rate}; $${s.cost_usd.toFixed(5)} spent${s.cost_unknown ? ` (lower bound: ${s.cost_unknown} call(s) with unknown cost)` : ''}`);
}
if (reconciliation) {
  const counts = `${reconciliation.verified_generation_calls}/${reconciliation.total_calls} generations verified; ${reconciliation.provider_cost_calls} provider-billed, ${reconciliation.estimated_cost_calls} estimated, ${reconciliation.cost_unknown_calls} unknown`;
  const label = reconciliation.status === 'reconciled' ? 'reconciled' : reconciliation.status === 'mismatch' ? 'MISMATCH' : 'unavailable';
  const billedPart = reconciliation.billed_cost_usd !== null ? ` vs billed $${reconciliation.billed_cost_usd.toFixed(5)}` : '';
  const diffPart = reconciliation.diff_usd !== null
    ? `diff ${reconciliation.diff_usd < 0 ? '-' : '+'}$${Math.abs(reconciliation.diff_usd).toFixed(5)}; `
    : '';
  const notePart = reconciliation.note && reconciliation.status !== 'reconciled' ? `; ${reconciliation.note}` : '';
  console.log(`reconciliation: ${label} — reported $${reconciliation.reported_cost_usd.toFixed(5)}${billedPart} (${diffPart}${counts}${notePart})`);
}
process.exit(rows.every((r) => r.pass === true) ? 0 : 1);
