import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MIN_NOTICES_FOR_RATE, summarize, usageJob, usageLogRow, type FixtureFile, type RunRow,
} from '../../src/lib/chat/eval/notice-verify';

const ROOT = process.cwd();
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const SCRIPT = join(ROOT, 'scripts/eval/notice-verify.mts');
const FROZEN = join(ROOT, 'src/lib/chat/eval/notice-verify-fixtures/winhall-brook-2026-12.json');
const WINHALL = JSON.parse(readFileSync(FROZEN, 'utf8')) as FixtureFile;

let tmp = '';
let fixtures = '';
let answers = '';

/** The runner is a top-level script, so it is tested as a process. No env is passed on: no key, no database, no network. */
function run(args: string[]) {
  const r = spawnSync(TSX, ['--tsconfig', 'tsconfig.json', SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: { PATH: process.env.PATH ?? '', HOME: tmp },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}\n${r.stderr}` };
}

const row = (over: Partial<RunRow>): RunRow => ({
  job: 'extract', model: 'm', fixture_id: 'f1', pass: true, cost_usd: 0.01, input_tokens: 10, output_tokens: 5, ...over,
});

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'notice-verify-cli-'));
  fixtures = join(tmp, 'fixtures');
  answers = join(tmp, 'answers');
  mkdirSync(fixtures);
  mkdirSync(answers);
  copyFileSync(FROZEN, join(fixtures, `${WINHALL.id}.json`));
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('scripts/eval/notice-verify.mts: arguments and fixtures (exit 2 = usage or fixture error)', () => {
  it('refuses a missing or unknown --job', () => {
    for (const args of [[], ['--job', 'nonsense']]) {
      const r = run(['--fixtures', fixtures, '--answers', answers, ...args]);
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/--job must be one of ask \| extract \| matrix \| draft \| bakeoff/);
    }
  });

  it('refuses both or neither of --answers and --models', () => {
    const neither = run(['--fixtures', fixtures, '--job', 'extract']);
    expect(neither.code).toBe(2);
    expect(neither.stderr).toMatch(/exactly one of --answers/);
    const both = run(['--fixtures', fixtures, '--job', 'extract', '--answers', answers, '--models', join(tmp, 'specs.json')]);
    expect(both.code).toBe(2);
    expect(both.stderr).toMatch(/exactly one of --answers/);
  });

  it('refuses --models without --out, before any call', () => {
    const r = run(['--fixtures', fixtures, '--job', 'extract', '--models', join(tmp, 'specs.json')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--out <dir> is required with --models/);
  });

  it('refuses --log-db without Supabase env, before reading the model specs or making a paid call', () => {
    const r = run(['--fixtures', fixtures, '--job', 'extract', '--models', join(tmp, 'does-not-exist.json'), '--out', join(tmp, 'out'), '--log-db']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/--log-db needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
    expect(existsSync(join(tmp, 'out'))).toBe(false);
  });

  it('reads the shared { note, models } model-file shape as well as a bare array (validates before any call)', () => {
    const spec = join(tmp, 'wrapped-specs.json');
    writeFileSync(spec, JSON.stringify({ note: 'shared shape', models: [{ id: 'x' }] }));
    const r = run(['--fixtures', fixtures, '--job', 'extract', '--models', spec, '--out', join(tmp, 'out-wrapped')]);
    expect(r.code).toBe(2);
    expect(r.stderr).not.toMatch(/no model specs/);
    expect(r.stderr).toMatch(/x: base_url must start with http/);
  });

  it('refuses an empty fixture directory and an --only that matches nothing', () => {
    const empty = join(tmp, 'empty');
    mkdirSync(empty);
    const none = run(['--fixtures', empty, '--job', 'extract', '--answers', answers]);
    expect(none.code).toBe(2);
    expect(none.stderr).toMatch(/no fixtures in/);
    const unmatched = run(['--fixtures', fixtures, '--only', 'no-such-id', '--job', 'extract', '--answers', answers]);
    expect(unmatched.code).toBe(2);
    expect(unmatched.stderr).toMatch(/no fixtures in .* matching no-such-id/);
  });

  it('refuses a fixture whose must_quote is not in its notice_text, and one whose file name is not <id>.json', () => {
    const bad = join(tmp, 'bad-quote');
    mkdirSync(bad);
    writeFileSync(join(bad, `${WINHALL.id}.json`), JSON.stringify({ ...WINHALL, must_quote: ['A sentence the notice never says.'] }));
    const wrongQuote = run(['--fixtures', bad, '--job', 'extract', '--answers', answers]);
    expect(wrongQuote.code).toBe(2);
    expect(wrongQuote.stderr).toMatch(/fixture is wrong, the run does not count/);
    expect(wrongQuote.stderr).toMatch(/must_quote not in notice_text/);

    const misnamed = join(tmp, 'misnamed');
    mkdirSync(misnamed);
    writeFileSync(join(misnamed, 'other-name.json'), JSON.stringify(WINHALL));
    const wrongName = run(['--fixtures', misnamed, '--job', 'extract', '--answers', answers]);
    expect(wrongName.code).toBe(2);
    expect(wrongName.stderr).toMatch(/file name must be <id>\.json/);
  });
});

describe('scripts/eval/notice-verify.mts: --dry-run', () => {
  it('prints each fixture prompt, exits 0, and needs no --job, no answers and no model', () => {
    const r = run(['--fixtures', fixtures, '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`=== ${WINHALL.id}`);
    expect(r.stdout).toContain(WINHALL.notice_text.slice(0, 80));
  });

  it('honours --only', () => {
    const second = { ...WINHALL, id: 'second-notice' };
    const two = join(tmp, 'two');
    mkdirSync(two);
    writeFileSync(join(two, `${WINHALL.id}.json`), JSON.stringify(WINHALL));
    writeFileSync(join(two, 'second-notice.json'), JSON.stringify(second));
    const r = run(['--fixtures', two, '--only', 'second-notice', '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('=== second-notice');
    expect(r.stdout).not.toContain(`=== ${WINHALL.id}`);
  });
});

describe('scripts/eval/notice-verify.mts: --answers offline grading (a saved reply has no cost, so it never counts)', () => {
  const goodReply = JSON.stringify({
    requirements: WINHALL.must_quote.map((quote) => ({ quote, source: `Notice ${WINHALL.notice_id}` })),
    missing: WINHALL.must_refuse,
  });

  it('a checker-passing reply is still an error with exit 1, because the cost is unknown', () => {
    const dir = join(tmp, 'answers-good');
    mkdirSync(dir);
    writeFileSync(join(dir, `${WINHALL.id}.json`), goodReply);
    const r = run(['--fixtures', fixtures, '--job', 'extract', '--answers', dir, '--model', 'saved-model']);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(new RegExp(`extract\\tsaved-model\\t${WINHALL.id}\\tERROR\\tcost unknown\\ta pass with no cost is not a result \\(checker: pass\\)`));
    expect(r.stdout).toMatch(/saved-model: 0 pass, 0 fail on 0 notice\(s\) with known cost; 0 ungraded; 1 with no cost \(not counted\); no percentage until 10 notices; \$0\.00000 spent \(lower bound: 1 call\(s\) with unknown cost\)/);
  });

  it('a checker-failing reply reports the checker verdict next to the missing-cost error', () => {
    const dir = join(tmp, 'answers-bad');
    mkdirSync(dir);
    writeFileSync(join(dir, `${WINHALL.id}.json`), JSON.stringify({ requirements: [{ quote: 'Invented sentence.', source: 'x' }], missing: [] }));
    const r = run(['--fixtures', fixtures, '--job', 'extract', '--answers', dir]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/\tsaved\t/);
    expect(r.stdout).toMatch(/\(checker: fail\)/);
  });

  it('a missing reply file and an unparseable reply are ungraded errors, exit 1', () => {
    const dir = join(tmp, 'answers-broken');
    mkdirSync(dir);
    const none = run(['--fixtures', fixtures, '--job', 'ask', '--answers', dir]);
    expect(none.code).toBe(1);
    expect(none.stdout).toContain('ERROR');
    expect(none.stdout).toContain('no saved reply');

    writeFileSync(join(dir, `${WINHALL.id}.json`), 'this is not json');
    const junk = run(['--fixtures', fixtures, '--job', 'ask', '--answers', dir]);
    expect(junk.code).toBe(1);
    expect(junk.stdout).toContain('reply is not JSON');
  });

  it('writes no usage row and no artifacts', () => {
    const dir = join(tmp, 'answers-nofiles');
    mkdirSync(dir);
    writeFileSync(join(dir, `${WINHALL.id}.json`), goodReply);
    run(['--fixtures', fixtures, '--job', 'extract', '--answers', dir]);
    expect(existsSync(join(tmp, 'llm_usage_log.jsonl'))).toBe(false);
    expect(existsSync(join(ROOT, 'llm_usage_log.jsonl'))).toBe(false);
  });
});

describe('usageJob and usageLogRow (the llm_usage_log row the live mode appends)', () => {
  it('encodes job, fixture and result in the job name; null is error', () => {
    expect(usageJob({ job: 'extract', fixture_id: 'f1', pass: true })).toBe('notice_verify:extract:f1:pass');
    expect(usageJob({ job: 'ask', fixture_id: 'f1', pass: false })).toBe('notice_verify:ask:f1:fail');
    expect(usageJob({ job: 'bakeoff', fixture_id: 'f2', pass: null })).toBe('notice_verify:bakeoff:f2:error');
  });

  it('keeps an unknown cost and unknown token counts null, never 0', () => {
    const logged = usageLogRow(row({ cost_usd: null, input_tokens: null, output_tokens: null, pass: null }), 'openai', '2020-01-01T00:00:00.000Z');
    expect(logged).toEqual({
      user_email: null,
      tool: 'eval_notice_verify',
      job: 'notice_verify:extract:f1:error',
      provider: 'openai',
      model: 'm',
      prompt_tokens: null,
      completion_tokens: null,
      cost_usd: null,
      created_at: '2020-01-01T00:00:00.000Z',
    });
  });

  it('carries measured cost and tokens as they are', () => {
    const logged = usageLogRow(row({ cost_usd: 0.0123, input_tokens: 100, output_tokens: 20 }), 'anthropic', '2020-01-01T00:00:00.000Z');
    expect(logged).toMatchObject({ cost_usd: 0.0123, prompt_tokens: 100, completion_tokens: 20, provider: 'anthropic', job: 'notice_verify:extract:f1:pass' });
  });
});

describe('summarize (the per-model lines the runner prints)', () => {
  it('a graded run the runner demoted for its missing cost (pass null, check kept) is no_cost, not an ungraded error', () => {
    const check = { id: 'a', pass: true, missingQuote: [], invented: [], filled: [] };
    const [s] = summarize([
      row({ fixture_id: 'a', pass: null, cost_usd: null, input_tokens: null, output_tokens: null, check, error: 'a pass with no cost is not a result (checker: pass)' }),
      row({ fixture_id: 'b', pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: 'HTTP 500' }),
    ]);
    expect(s).toMatchObject({ notices: 0, errors: 1, no_cost: 1, cost_unknown: 2 });
  });

  it('counts only graded runs with a known cost, and keeps ungraded and no-cost runs apart', () => {
    const [s] = summarize([
      row({ fixture_id: 'a', pass: true, cost_usd: 0.01 }),
      row({ fixture_id: 'b', pass: false, cost_usd: 0.02 }),
      row({ fixture_id: 'c', pass: null, cost_usd: 0.03, error: 'reply is not JSON' }),
      row({ fixture_id: 'd', pass: true, cost_usd: null }),
    ]);
    expect(s).toMatchObject({ model: 'm', notices: 2, passes: 1, fails: 1, errors: 1, no_cost: 1, pass_rate: null, cost_unknown: 1 });
    expect(s.cost_usd).toBeCloseTo(0.06, 10);
  });

  it('gives no percentage under the notice floor and a rate at it', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => row({ fixture_id: `f${i}`, pass: i % 2 === 0 }));
    expect(summarize(rows(MIN_NOTICES_FOR_RATE - 1))[0].pass_rate).toBeNull();
    expect(summarize(rows(MIN_NOTICES_FOR_RATE))[0].pass_rate).toBe(0.5);
  });

  it('summarizes each model separately', () => {
    const out = summarize([row({ model: 'a' }), row({ model: 'b', pass: false })]);
    expect(out.map((s) => [s.model, s.passes, s.fails])).toEqual([['a', 1, 0], ['b', 0, 1]]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// A live run against a fake OpenAI-compatible provider on localhost: the runner's real call path, no key, no network.
// muse-glimmer (high) on 2026-12-21 stopped at exactly 4000 output tokens mid-JSON and was reported as "reply is not
// JSON", which hid that the runner's own limit cut it off.
// ---------------------------------------------------------------------------------------------------------------------

function runAsync(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(TSX, ['--tsconfig', 'tsconfig.json', SCRIPT, ...args], { cwd: ROOT, env: { PATH: process.env.PATH ?? '', HOME: tmp } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('scripts/eval/notice-verify.mts: a reply cut off at the output limit', () => {
  let server: Server;
  let reply: { content: string | null; finish_reason: string; completion_tokens: number; id?: string; cost?: number; billedCost?: number };
  const billedById = new Map<string, number>();
  const seen: Array<{ max_tokens: number }> = [];
  let base = '';

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.method === 'GET' && req.url?.startsWith('/v1/generation')) {
        const id = new URL(req.url, 'http://127.0.0.1').searchParams.get('id') ?? '';
        res.setHeader('content-type', 'application/json');
        if (!billedById.has(id)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'not found' }));
          return;
        }
        res.end(JSON.stringify({ data: { total_cost: billedById.get(id), provider_name: 'MockProvider' } }));
        return;
      }
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        seen.push(JSON.parse(body));
        if (reply.id && reply.billedCost !== undefined) billedById.set(reply.id, reply.billedCost);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          ...(reply.id ? { id: reply.id } : {}),
          choices: [{ message: { content: reply.content }, finish_reason: reply.finish_reason }],
          usage: { prompt_tokens: 663, completion_tokens: reply.completion_tokens, ...(reply.cost !== undefined ? { cost: reply.cost } : {}) },
        }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const specFile = (over: Record<string, unknown> = {}) => {
    const f = join(tmp, `spec-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify([{ id: 'fake/reasoner', base_url: base, model: 'fake', price_in_per_m: 0.3, price_out_per_m: 1.2, json_mode: false, ...over }]));
    return f;
  };

  it('reports it as cut off at the limit (ungraded, with its cost), not as "reply is not JSON"', async () => {
    reply = { content: '{"requirements":[{"quote":"Contractor shall', finish_reason: 'length', completion_tokens: 4000 };
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', join(tmp, 'out-cut')]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tERROR\t0\.00\d+\tcut off at the output limit \(4000 tokens\) before the reply finished/);
    expect(r.out).not.toMatch(/reply is not JSON/);
  }, 120_000);

  it('reports a reasoning model that returned no content at the limit as cut off with no reply, keeping its cost (Max P2 on #3578)', async () => {
    reply = { content: '', finish_reason: 'length', completion_tokens: 4000 };
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', join(tmp, 'out-empty-cut')]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tERROR\t0\.00\d+\tcut off at the output limit \(4000 tokens\) with no reply/);
    expect(r.out).not.toMatch(/empty response/);
    expect(r.out).not.toMatch(/\tno reply$/m);
  }, 120_000);

  it('reports null content at the limit the same way, and keeps the real tokens and cost in the saved row and the usage log', async () => {
    reply = { content: null, finish_reason: 'length', completion_tokens: 4000 };
    const out = join(tmp, 'out-null-cut');
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', out]);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tERROR\t0\.00\d+\tcut off at the output limit \(4000 tokens\) with no reply/);
    expect(r.out).not.toMatch(/cost unknown/);
    const saved = JSON.parse(readFileSync(join(out, 'bakeoff', 'fake_reasoner', `${WINHALL.id}.json`), 'utf8'));
    expect(saved).toMatchObject({ pass: null, input_tokens: 663, output_tokens: 4000, reply: '' });
    expect(saved.cost_usd).toBeGreaterThan(0);
    expect(existsSync(join(out, 'bakeoff', 'fake_reasoner', 'replies', `${WINHALL.id}.json`))).toBe(false);
    expect(readFileSync(join(out, 'llm_usage_log.jsonl'), 'utf8')).toMatch(/"completion_tokens":4000/);
  }, 120_000);

  it("uses the model's own max_tokens and names that limit", async () => {
    seen.length = 0;
    reply = { content: '{"requirements":[', finish_reason: 'length', completion_tokens: 16000 };
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile({ max_tokens: 16000 }), '--out', join(tmp, 'out-cut16')]);
    expect(seen.map((b) => b.max_tokens)).toEqual([16000]);
    expect(r.out).toMatch(/cut off at the output limit \(16000 tokens\)/);
  }, 120_000);

  it('still grades a reply that finished normally, and writes spend-reconciliation.json (unavailable on non-OpenRouter)', async () => {
    reply = {
      content: JSON.stringify({ requirements: WINHALL.must_quote.map((quote) => ({ quote, source: 'notice' })), missing: [] }),
      finish_reason: 'stop', completion_tokens: 120,
    };
    const out = join(tmp, 'out-ok');
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', out]);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tpass\t/);
    expect(r.code).toBe(0);
    const rec = JSON.parse(readFileSync(join(out, 'spend-reconciliation.json'), 'utf8'));
    expect(rec).toMatchObject({ status: 'unavailable', total_calls: 1, verified_generation_calls: 0, estimated_cost_calls: 1, provider_cost_calls: 0, billed_cost_usd: null, diff_usd: null });
  }, 120_000);

  it('records provider-billed usage.cost, generation_id, and reconciles against /v1/generation when --reconcile-generations is set', async () => {
    reply = {
      id: 'gen-test-999',
      content: JSON.stringify({ requirements: WINHALL.must_quote.map((quote) => ({ quote, source: 'notice' })), missing: [] }),
      finish_reason: 'stop', completion_tokens: 120, cost: 0.00432, billedCost: 0.00432,
    };
    const out = join(tmp, 'out-reconciled');
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile({ price_in_per_m: null, price_out_per_m: null }), '--out', out, '--reconcile-generations']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tpass\t0\.00432\t/);
    expect(r.out).toMatch(/reconciliation: reconciled — reported \$0\.00432 vs billed \$0\.00432 \(diff \+\$0\.00000; 1\/1 generations verified; 1 provider-billed, 0 estimated, 0 unknown\)/);
    const saved = JSON.parse(readFileSync(join(out, 'bakeoff', 'fake_reasoner', `${WINHALL.id}.json`), 'utf8'));
    expect(saved).toMatchObject({ pass: true, cost_usd: 0.00432, cost_source: 'provider', generation_id: 'gen-test-999' });
    const rec = JSON.parse(readFileSync(join(out, 'spend-reconciliation.json'), 'utf8'));
    expect(rec).toEqual({
      status: 'reconciled',
      total_calls: 1,
      reported_cost_usd: 0.00432,
      billed_cost_usd: 0.00432,
      diff_usd: 0,
      verified_generation_calls: 1,
      cost_unknown_calls: 0,
      provider_cost_calls: 1,
      estimated_cost_calls: 0,
      generations: [
        { fixture_id: WINHALL.id, model: 'fake/reasoner', generation_id: 'gen-test-999', reported_cost_usd: 0.00432, billed_cost_usd: 0.00432, provider_name: 'MockProvider' },
      ],
    });
  }, 120_000);

  it('flags MISMATCH when estimated/reported cost differs from server-side /v1/generation total_cost', async () => {
    reply = {
      id: 'gen-mismatch-1',
      content: JSON.stringify({ requirements: WINHALL.must_quote.map((quote) => ({ quote, source: 'notice' })), missing: [] }),
      finish_reason: 'stop', completion_tokens: 120, cost: 0.00432, billedCost: 0.00999,
    };
    const out = join(tmp, 'out-mismatch');
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', out, '--reconcile-generations']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/reconciliation: MISMATCH — reported \$0\.00432 vs billed \$0\.00999 \(diff -\$0\.00567;/);
    const rec = JSON.parse(readFileSync(join(out, 'spend-reconciliation.json'), 'utf8'));
    expect(rec).toMatchObject({ status: 'mismatch', reported_cost_usd: 0.00432, billed_cost_usd: 0.00999, diff_usd: -0.00567 });
  }, 120_000);

  it('keeps measured cost and tokens on a non-cut-off empty-response error', async () => {
    reply = { id: 'gen-empty-1', content: '', finish_reason: 'stop', completion_tokens: 50, cost: 0.00025 };
    const out = join(tmp, 'out-empty-stop');
    const r = await runAsync(['--fixtures', fixtures, '--job', 'bakeoff', '--models', specFile(), '--out', out]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/fake\/reasoner\t\S+\tERROR\t0\.00025\tfake\/reasoner: empty response/);
    const saved = JSON.parse(readFileSync(join(out, 'bakeoff', 'fake_reasoner', `${WINHALL.id}.json`), 'utf8'));
    expect(saved).toMatchObject({ pass: null, cost_usd: 0.00025, cost_source: 'provider', generation_id: 'gen-empty-1', input_tokens: 663, output_tokens: 50 });
  }, 120_000);
});
