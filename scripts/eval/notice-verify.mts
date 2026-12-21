/**
 * Notice verify runner (docs/benchmarks/notice-verify/README.md).
 *
 *   Offline, saved replies:  npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --answers <dir> [--model <name>]
 *   Live (paid):             npx tsx --tsconfig tsconfig.json scripts/eval/notice-verify.mts --models <specs.json> --out <dir>
 *   Print prompts only:      ... --dry-run
 *
 * `--fixtures <dir>` defaults to docs/benchmarks/notice-verify/fixtures. `--only id1,id2` limits the fixtures.
 * Offline mode reads <answers>/<fixture_id>.json (the raw model reply) and writes no usage row.
 * Live mode builds one llm_usage_log row per call (tool eval_notice_verify, job notice_verify:<fixture>:<result>) and
 * APPENDS IT TO <out>/llm_usage_log.jsonl by default: the database in .env.local is production, and a production write
 * needs Eric's explicit approval. `--log-db` also inserts the row into llm_usage_log in the env's Supabase; use it only
 * with that approval, or with env pointed at a test database. It also writes <out>/<model>/<fixture_id>.json.
 * Exit 0 = every graded run passed, 1 = a fail or an ungraded run, 2 = usage or fixture error.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkAnswer, fixtureProblems, MIN_NOTICES_FOR_RATE, NOTICE_VERIFY_TOOL, parseAnswer, renderNoticePrompt, summarize,
  usageLogRow, type FixtureFile, type RunRow,
} from '../../src/lib/chat/eval/notice-verify';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { createClient } from '@supabase/supabase-js';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (k: string) => argv.includes(`--${k}`);
const usage = (msg: string): never => { console.error(msg); process.exit(2); };

const fixtureDir = arg('fixtures') ?? 'docs/benchmarks/notice-verify/fixtures';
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

const rows: RunRow[] = [];
const answersDir = arg('answers');
const modelsFile = arg('models');
if (!!answersDir === !!modelsFile) usage('pass exactly one of --answers <dir> or --models <specs.json>');

if (answersDir) {
  const model = arg('model') ?? 'saved';
  for (const fx of fixtures) {
    const file = join(answersDir, `${fx.id}.json`);
    if (!existsSync(file)) { rows.push({ model, fixture_id: fx.id, pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: 'no saved reply' }); continue; }
    const parsed = parseAnswer(readFileSync(file, 'utf8'));
    if (!parsed.ok) { rows.push({ model, fixture_id: fx.id, pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: parsed.error }); continue; }
    const check = checkAnswer(fx, parsed.answer);
    // A saved reply carries no cost, so it is checked but never counted toward a result.
    rows.push({ model, fixture_id: fx.id, pass: check.pass, cost_usd: null, input_tokens: null, output_tokens: null, check });
  }
} else {
  const out = arg('out') ?? usage('--out <dir> is required with --models');
  const logDb = flag('log-db');
  const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  if (logDb) console.error('--log-db: inserting usage rows into llm_usage_log at NEXT_PUBLIC_SUPABASE_URL. That is production unless env says otherwise; it needs Eric\'s approval.');
  const specs = JSON.parse(readFileSync(modelsFile!, 'utf8')) as ModelSpec[];
  const errs = specs.flatMap(validateModelSpec);
  if (errs.length) usage(errs.join('\n'));
  for (const spec of specs) {
    const { call, stats } = openAiCompatibleCaller(spec);
    const dir = join(out, spec.id.replace(/[^\w.-]+/g, '_'));
    mkdirSync(dir, { recursive: true });
    for (const fx of fixtures) {
      let row: RunRow | undefined;
      let text = '';
      try {
        text = (await call({ system: '', user: renderNoticePrompt(fx.notice_text), maxTokens: 4000, temperature: 0 })).text;
      } catch (e) {
        row = { model: spec.id, fixture_id: fx.id, pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: (e as Error).message.slice(0, 300) };
      }
      const stat = stats[stats.length - 1];
      if (text) {
        const parsed = parseAnswer(text);
        const base = { model: spec.id, fixture_id: fx.id, cost_usd: stat.cost_usd, input_tokens: stat.input_tokens, output_tokens: stat.output_tokens };
        if (parsed.ok) { const check = checkAnswer(fx, parsed.answer); row = { ...base, pass: check.pass, check }; }
        else row = { ...base, pass: null, error: parsed.error };
      }
      row ??= { model: spec.id, fixture_id: fx.id, pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: 'no reply' };
      const logRow = usageLogRow(row, spec.id.split('/')[0], new Date().toISOString());
      appendFileSync(join(out, 'llm_usage_log.jsonl'), `${JSON.stringify(logRow)}\n`);
      if (logDb) {
        const { error } = await db().from('llm_usage_log').insert(logRow);
        if (error) console.error(`llm_usage_log insert failed for ${fx.id}: ${error.message} (row kept in llm_usage_log.jsonl)`);
      }
      rows.push(row);
      writeFileSync(join(dir, `${fx.id}.json`), JSON.stringify({ ...row, reply: text }, null, 2));
    }
  }
}

for (const r of rows) {
  const why = r.error ?? (r.check && !r.check.pass ? JSON.stringify({ missingQuote: r.check.missingQuote, invented: r.check.invented, filled: r.check.filled }) : '');
  console.log(`${r.model}\t${r.fixture_id}\t${r.pass === null ? 'ERROR' : r.pass ? 'pass' : 'FAIL'}\t${r.cost_usd ?? 'cost unknown'}\t${why}`);
}
for (const s of summarize(rows)) {
  const rate = s.pass_rate === null ? `no percentage until ${MIN_NOTICES_FOR_RATE} notices` : `${(s.pass_rate * 100).toFixed(1)}%`;
  console.log(`${s.model}: ${s.passes} pass, ${s.fails} fail on ${s.notices} notice(s) with known cost; ${s.errors} ungraded; ${s.no_cost} with no cost (not counted); ${rate}; $${s.cost_usd.toFixed(5)} spent${s.cost_unknown ? ` (lower bound: ${s.cost_unknown} call(s) with unknown cost)` : ''}`);
}
process.exit(rows.every((r) => r.pass === true) ? 0 : 1);
