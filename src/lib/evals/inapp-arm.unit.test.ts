import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatTurn } from '@/lib/chat/eval/chat-client';
import {
  turnRecord, turnCost, modelCalls, aggregateCrossesTier, armModelProblem, turnOrder, preflightHost, evaluatePassRule,
  NOT_RESEARCH_ERROR, type ArmSummary, type PassRule,
} from './inapp-arm';

const SHA = 'a'.repeat(40);
const HOST = 'https://market-assassin-abc123xyz-team.vercel.app';
const usageEvent = (model: string | null, usage: Record<string, number> | null, notices: string[] = []) => ({
  type: 'trace_usage', planner: null, answer: model === null && usage === null ? null : { provider: 'anthropic', model, usage }, notices,
});
const turn = (over: Partial<ChatTurn> = {}): ChatTurn => ({
  answer: 'The VA Florida medical staffing notice closes soon.',
  evidence: [
    { tool: 'find_opportunities', status: 'ok', result_excerpt: '{"open":[1]}', truncated: false },
    { tool: 'lookup_solicitation', status: 'ok', result_excerpt: '{"notice":"x"}', truncated: true },
  ],
  actions: [], engine: 'research', error: null, sessionId: 's1',
  usage: [usageEvent('claude-haiku-5-5', { prompt_tokens: 60_000, completion_tokens: 2_000, cached_input_tokens: 0, cache_write_tokens: 0 }, ['research_engine'])],
  timing: { ttft_ms: 900, total_ms: 42_500 },
  ...over,
});

describe('turnRecord: one chat turn in the grade-pooled format', () => {
  it('maps answer, tool calls, seconds, model, deployment and truncation', () => {
    const r = turnRecord({ arm: 'H', promptId: 'V1', run: 1, turn: turn(), host: HOST, sha: SHA });
    expect(r.answer).toContain('VA Florida');
    expect(r.tool_calls).toEqual([
      { tool: 'find_opportunities', args: null, result_excerpt: '{"open":[1]}', truncated: false },
      { tool: 'lookup_solicitation', args: null, result_excerpt: '{"notice":"x"}', truncated: true },
    ]);
    expect(r.seconds).toBe(42.5);
    expect(r.model).toBe('claude-haiku-5-5');
    expect(r.models).toEqual(['claude-haiku-5-5']);
    expect(r.error).toBeNull();
    expect(r.deployment).toEqual({ host: HOST, sha: SHA });
    expect(r.truncated_evidence).toBe(1);
    expect(r.notices).toEqual(['research_engine']);
    expect(typeof r.cost_usd).toBe('number');
    expect(r.cost_usd).toBeGreaterThan(0);
  });

  it('a turn on the standard engine (daily cap / flag off) is a failed turn with no gradable answer', () => {
    const r = turnRecord({ arm: 'O', promptId: 'B2', run: 2, turn: turn({ engine: 'standard' }), host: HOST, sha: SHA });
    expect(r.error).toBe(NOT_RESEARCH_ERROR);
    expect(r.answer).toBe('');
  });

  it('a stream error wins and the partial answer is dropped', () => {
    const r = turnRecord({ arm: 'O', promptId: 'B2', run: 2, turn: turn({ error: 'turn failed: timeout' }), host: HOST, sha: SHA });
    expect(r.error).toBe('turn failed: timeout');
    expect(r.answer).toBe('');
  });

  it('writes only whitelisted fields: no account, token or session id can reach the file', () => {
    const r = turnRecord({ arm: 'H', promptId: 'V1', run: 1, turn: turn({ sessionId: 'secret-session' }), host: HOST, sha: SHA });
    expect(Object.keys(r).sort()).toEqual(['answer', 'arm', 'cost_usd', 'deployment', 'error', 'id', 'model', 'models', 'notices', 'prompt_id', 'run', 'seconds', 'tool_calls', 'truncated_evidence']);
    expect(JSON.stringify(r)).not.toContain('secret-session');
  });

  it('missing timing is unknown seconds, never 0', () => {
    expect(turnRecord({ arm: 'H', promptId: 'V1', run: 1, turn: turn({ timing: undefined }), host: HOST, sha: SHA }).seconds).toBeNull();
  });
});

describe('turnCost: unknown is never zero', () => {
  it('prices every reported call', () => {
    const one = turnCost([usageEvent('claude-opus-5-5', { prompt_tokens: 1_000_000, completion_tokens: 0 })]);
    expect(one).toBeGreaterThan(0);
    const two = turnCost([{ ...usageEvent('claude-opus-5-5', { prompt_tokens: 1_000_000, completion_tokens: 0 }), planner: { model: 'claude-opus-5-5', usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } } }]);
    expect(two).toBeCloseTo((one as number) * 2, 5);
  });
  it('no trace_usage → null', () => expect(turnCost([])).toBeNull());
  it('an answer with no usage → null', () => expect(turnCost([usageEvent('claude-haiku-5-5', null)])).toBeNull());
  it('an unpriced model → null (costOf alone would say 0)', () => expect(turnCost([usageEvent('mystery-model-9', { prompt_tokens: 10, completion_tokens: 10 })])).toBeNull());
  it('a failed research turn with answer:null and no planner → null', () => expect(turnCost([usageEvent(null, null)])).toBeNull());
  it('modelCalls reads planner and answer', () => {
    expect(modelCalls([{ planner: { model: 'p', usage: {} }, answer: { model: 'a', usage: {} } }]).map((c) => c.model)).toEqual(['p', 'a']);
  });
});

describe('armModelProblem: a mid-run deploy or a broken allowlist cannot mix arms', () => {
  const rec = (arm: 'H' | 'O', model: string | null) => ({ ...turnRecord({ arm, promptId: 'V1', run: 1, turn: turn(), host: HOST, sha: SHA }), model });
  it('first turn of each arm is fine', () => {
    expect(armModelProblem({}, rec('H', 'claude-haiku-5-5'))).toBeNull();
    expect(armModelProblem({ H: 'claude-haiku-5-5' }, rec('O', 'claude-opus-5-5'))).toBeNull();
  });
  it('an arm that changes model stops the run', () => {
    expect(armModelProblem({ H: 'claude-haiku-5-5' }, rec('H', 'claude-opus-5-5'))).toMatch(/changed model/);
  });
  it('both arms on one model stops the run', () => {
    expect(armModelProblem({ H: 'claude-opus-5-5' }, rec('O', 'claude-opus-5-5'))).toMatch(/not separating/);
  });
  it('a turn with no model reported is not judged here', () => {
    expect(armModelProblem({ H: 'x' }, rec('H', null))).toBeNull();
  });
});

describe('turnOrder', () => {
  it('interleaves arms per question, alternating which goes first, run by run', () => {
    expect(turnOrder(['V1', 'V2'], [1, 2]).map((t) => `${t.run}${t.promptId}${t.arm}`)).toEqual([
      '1V1H', '1V1O', '1V2O', '1V2H', '2V1H', '2V1O', '2V2O', '2V2H',
    ]);
  });
});

describe('preflightHost: refused before any paid call', () => {
  it('accepts a unique preview URL that GitHub says serves the expected commit', () => {
    expect(preflightHost(HOST, SHA, SHA)).toBeNull();
  });
  it.each([
    ['https://getmindy.ai', /production/],
    ['https://mcp.getmindy.ai', /production/],
    ['http://market-assassin-abc-team.vercel.app', /preview deployment URL/],
    ['https://example.com', /preview deployment URL/],
    ['https://market-assassin-git-feat-x-team.vercel.app', /branch alias/],
    ['not a url', /not a URL/],
  ])('refuses %s', (h, re) => {
    expect(preflightHost(h, SHA, SHA)).toMatch(re);
  });
  it('refuses a short or missing --sha', () => {
    expect(preflightHost(HOST, 'abc123', SHA)).toMatch(/40-character/);
    expect(preflightHost(HOST, undefined, SHA)).toMatch(/40-character/);
  });
  it('refuses an unverifiable commit (unknown is not a match)', () => {
    expect(preflightHost(HOST, SHA, null)).toMatch(/could not confirm/);
  });
  it('refuses a different commit', () => {
    expect(preflightHost(HOST, SHA, 'b'.repeat(40))).toMatch(/serves b+/);
  });
});

describe('evaluatePassRule: the frozen rule', () => {
  const rule = JSON.parse(readFileSync(join(process.cwd(), 'docs/benchmarks/inapp-repro/pass-rule.json'), 'utf8')).rule as PassRule;
  const o: ArmSummary = {
    critical_facts_per_run: 90, invented_names_total: 4, invented_names_in_b: 1, recommendations_with_evidence_pct: 80,
    costs_usd: [1.0, 1.2], p90_seconds: 100, failed_turns: 2, harness_failed_turns: 0,
  };
  const h: ArmSummary = { ...o, invented_names_in_b: 0, costs_usd: [0.2, 0.3], p90_seconds: 115 };

  it('the committed rule has the thresholds PLAN.md states', () => {
    expect(rule).toEqual({ facts_min_ratio: 1, recommendations_max_drop_pp: 5, cost_max_ratio: 0.5, p90_seconds_max_ratio: 1.2 });
  });
  it('passes when every criterion holds', () => {
    const r = evaluatePassRule(rule, h, o);
    expect(r.criteria.filter((c) => !c.pass)).toEqual([]);
    expect(r.pass).toBe(true);
  });
  it('a null cost on either arm FAILS the cost criterion (never passes, never 0)', () => {
    for (const [hh, oo] of [[{ ...h, costs_usd: [0.2, null] }, o], [h, { ...o, costs_usd: [null, 1.2] }]] as const) {
      const r = evaluatePassRule(rule, hh, oo);
      expect(r.criteria.find((c) => c.id === 'cost')).toMatchObject({ pass: false });
      expect(r.pass).toBe(false);
    }
  });
  it('no cost data at all fails the cost criterion', () => {
    expect(evaluatePassRule(rule, { ...h, costs_usd: [] }, o).criteria.find((c) => c.id === 'cost')?.pass).toBe(false);
  });
  it.each([
    ['facts', { critical_facts_per_run: 89 }],
    ['invented_names', { invented_names_total: 5 }],
    ['invented_names', { invented_names_in_b: 1 }],
    ['recommendations', { recommendations_with_evidence_pct: 74.9 }],
    ['cost', { costs_usd: [0.6, 0.6] }],
    ['p90_seconds', { p90_seconds: 121 }],
    ['failed_turns', { failed_turns: 3 }],
    ['failed_turns', { harness_failed_turns: 1 }],
  ] as const)('fails %s on %j', (id, change) => {
    const r = evaluatePassRule(rule, { ...h, ...change } as ArmSummary, o);
    expect(r.criteria.find((c) => c.id === id)?.pass).toBe(false);
    expect(r.pass).toBe(false);
  });
});

/** Codex review of 30ccc996 (4 findings): each is a regression test, red at 30ccc996. */
describe('review fixes: the records feed both graders', () => {
  it('a turn file carries `id` and every tool call\'s args (thoroughness.mts reads t.id and JSON.stringify(c.args))', () => {
    const t = turn({ evidence: [
      { tool: 'find_opportunities', status: 'ok', args: { query: 'medical staffing', agency: 'VA' }, result_excerpt: 'x' },
      { tool: 'lookup_solicitation', status: 'ok', result_excerpt: 'y' },
    ] });
    const r = turnRecord({ arm: 'H', promptId: 'V1', run: 2, turn: t, host: HOST, sha: SHA }) as unknown as Record<string, unknown>;
    expect(r.id).toBe('V1');
    expect(r.run).toBe(2);
    const calls = r.tool_calls as Array<{ args: unknown }>;
    expect(calls[0].args).toEqual({ query: 'medical staffing', agency: 'VA' });
    expect(calls[1]).toHaveProperty('args', null);
    // thoroughness.mts's own use: must not throw for any call.
    expect(() => calls.map((c) => JSON.stringify(c.args).toLowerCase())).not.toThrow();
  });
});

describe('review fixes: a summed research usage is never priced as one request', () => {
  const req = { prompt_tokens: 60_000, completion_tokens: 1_000, cached_input_tokens: 0, cache_write_tokens: 0 };
  const sum = { prompt_tokens: 120_000, completion_tokens: 2_000, cached_input_tokens: 0, cache_write_tokens: 0 };
  it('Codex\'s example: 2 x 60k Haiku requests cost $0.013 when per-request usage is streamed', () => {
    expect(turnCost([{ answer: { model: 'claude-haiku-5-5', usage: sum, requests: [req, req] } }])).toBeCloseTo(0.013, 5);
  });
  it('the same turn with only the 120k sum is UNKNOWN (null), never the $0.065 long-tier price', () => {
    expect(turnCost([{ answer: { model: 'claude-haiku-5-5', usage: sum } }])).toBeNull();
  });
  it('a Haiku sum under the tier threshold prices exactly (linear)', () => {
    expect(turnCost([{ answer: { model: 'claude-haiku-5-5', usage: req } }])).toBeCloseTo(0.0065, 5);
  });
  it('a tier-free model (Opus) prices its sum exactly at any size', () => {
    const big = { prompt_tokens: 400_000, completion_tokens: 8_000, cached_input_tokens: 0, cache_write_tokens: 0 };
    expect(turnCost([{ answer: { model: 'claude-opus-5-5', usage: big } }])).toBeCloseTo(400_000 * 4 / 1e6 + 8_000 * 20 / 1e6, 5);
  });
  it('aggregateCrossesTier: only a tiered model above its threshold', () => {
    expect(aggregateCrossesTier('claude-haiku-5-5', sum as never)).toBe(true);
    expect(aggregateCrossesTier('claude-haiku-5-5', req as never)).toBe(false);
    expect(aggregateCrossesTier('claude-opus-5-5', { ...sum, prompt_tokens: 900_000 } as never)).toBe(false);
  });
});

describe('review fixes: the documented grading commands work with the graders as written', () => {
  const root = process.cwd();
  const plan = readFileSync(join(root, 'docs/benchmarks/inapp-repro/PLAN.md'), 'utf8');
  const cmds = [...plan.matchAll(/```bash\n([^`]*?)\n```/g)].map((m) => m[1]).filter((c) => /mcp-arm\/(grade-pooled|thoroughness)\.mts/.test(c));
  it('grade-pooled runs ONCE (it always overwrites grades-pooled.json), on the combined question file', () => {
    const gp = cmds.filter((c) => c.includes('grade-pooled.mts'));
    expect(gp).toHaveLength(1);
    expect(gp[0]).toMatch(/--prompts docs\/benchmarks\/inapp-repro\/questions\.json(\s|$)/);
  });
  it('thoroughness --frozen is given the frozen file path', () => {
    const th = cmds.filter((c) => c.includes('thoroughness.mts'));
    expect(th).toHaveLength(1);
    const m = th[0].match(/--frozen (\S+)/);
    expect(m?.[1]).toBe('docs/benchmarks/harness/frozen-v2-2026-12-11.json');
    expect(() => readFileSync(join(root, m![1]), 'utf8')).not.toThrow();
  });
  it('amendment 1: grade-pooled and the facts criterion name the same judge (Hydrogen), never Neon', () => {
    const gp = cmds.filter((c) => c.includes('grade-pooled.mts'));
    expect(gp[0]).toMatch(/--judge google\/gemini-4-hydrogen(\s|$)/);
    const rule = JSON.parse(readFileSync(join(root, 'docs/benchmarks/inapp-repro/pass-rule.json'), 'utf8'));
    const facts = rule.criteria.find((c: { id: string }) => c.id === 'facts').text as string;
    expect(facts).toContain('google/gemini-4-hydrogen');
    expect(facts).not.toContain('gemini-4-neon');
    expect(plan).not.toMatch(/--judge google\/gemini-4-neon/);
  });

  it('questions.json is V1-V8 and B1-B7 verbatim from their sources', () => {
    const q = JSON.parse(readFileSync(join(root, 'docs/benchmarks/inapp-repro/questions.json'), 'utf8')).prompts;
    const v = JSON.parse(readFileSync(join(root, 'docs/benchmarks/harness/frozen-v2-2026-12-11.json'), 'utf8')).held_out_questions;
    const b = JSON.parse(readFileSync(join(root, 'tests/fixtures/claude-mcp-baseline/prompts.json'), 'utf8')).prompts.filter((p: { id: string }) => /^B[1-7]$/.test(p.id));
    expect(q.map((x: { id: string }) => x.id)).toEqual([...v.map((x: { id: string }) => x.id), ...b.map((x: { id: string }) => x.id)]);
    for (const x of v) expect(q.find((y: { id: string }) => y.id === x.id)).toEqual({ id: x.id, prompt: x.prompt, attachments: [] });
    for (const x of b) expect(q.find((y: { id: string }) => y.id === x.id)).toEqual({ id: x.id, prompt: x.prompt, attachments: x.attachments });
  });
});
