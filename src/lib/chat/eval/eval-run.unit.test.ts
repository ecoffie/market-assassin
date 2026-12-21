import { describe, it, expect } from 'vitest';
import { turnUsage, summarize, applyPassRule, judgeFamilyConflict, r10Score, comparisonMarkdown, type EvalItem } from './eval-run';

const usageEvent = (o: Partial<{ pModel: string; aModel: string; pIn: number; pOut: number; aIn: number; aOut: number; cached: number; reasoning: number; fallback: boolean }> = {}) => ({
  type: 'trace_usage',
  planner: { provider: 'openai', model: o.pModel ?? 'gpt-4o', usage: { prompt_tokens: o.pIn ?? 1000, completion_tokens: o.pOut ?? 50, ...(o.cached !== undefined ? { cached_input_tokens: o.cached } : {}) } },
  answer: { provider: 'openai', model: o.aModel ?? 'gpt-4o', usage: { prompt_tokens: o.aIn ?? 2000, completion_tokens: o.aOut ?? 400, ...(o.reasoning !== undefined ? { reasoning_tokens: o.reasoning } : {}) }, fallback: o.fallback ?? false },
});

const item = (id: string, score: number, o: Partial<EvalItem> & { ev?: Record<string, unknown> } = {}): EvalItem => ({
  id, suite: 'competition', score, max: 1, label: score ? 'pass' : 'fail', failures: [], error: null,
  ttft_ms: 900, total_ms: 9000, usage: turnUsage([o.ev ?? usageEvent()]), judge: null, ...o,
});

describe('turnUsage', () => {
  it('sums planner + answer tokens and prices each step at its own model', () => {
    const u = turnUsage([usageEvent({ pModel: 'gpt-6-luna', aModel: 'gpt-6-luna', pIn: 1_000_000, pOut: 0, aIn: 0, aOut: 1_000_000 })]);
    expect(u.prompt_tokens).toBe(1_000_000);
    expect(u.cost_usd).toBeCloseTo(0.1 + 0.5, 6);
    expect(u.missing).toBe(false);
  });
  it('prices cached input at the cache-read rate (#2971 costOf)', () => {
    // luna: input $0.10, cached $0.01, output $0.50 per 1M. 1M prompt of which 600K cached; no output, no answer usage.
    const u = turnUsage([usageEvent({ pModel: 'gpt-6-luna', aModel: 'gpt-6-luna', pIn: 1_000_000, pOut: 0, aIn: 0, aOut: 0, cached: 600_000 })]);
    expect(u.cost_usd).toBeCloseTo(0.4 * 0.10 + 0.6 * 0.01, 6);
  });
  it('cached / reasoning tokens are null when no step reported them (unknown is never 0)', () => {
    const u = turnUsage([usageEvent()]);
    expect(u.cached_tokens).toBeNull();
    expect(u.reasoning_tokens).toBeNull();
    expect(turnUsage([usageEvent({ cached: 640, reasoning: 120 })])).toMatchObject({ cached_tokens: 640, reasoning_tokens: 120 });
  });
  it('no trace_usage event = missing, not a free turn', () => {
    expect(turnUsage([])).toMatchObject({ missing: true, cost_usd: 0 });
  });
  it('flags a fallback-answered turn', () => {
    expect(turnUsage([usageEvent({ fallback: true, aModel: 'gpt-4o-mini' })])).toMatchObject({ fallback: true, answer_model: 'gpt-4o-mini' });
  });
});

describe('pass rule', () => {
  const base = [item('C1', 1), item('C2', 0), item('C3', 1)];
  it('passes with no regression and TTFT within budget (an improvement is fine)', () => {
    const v = applyPassRule(base, [item('C1', 1), item('C2', 1), item('C3', 1, { ttft_ms: 2300 })], 'luna-low');
    expect(v).toMatchObject({ pass: true, regressions: [] });
  });
  it('one lower score is a regression and fails the candidate', () => {
    const v = applyPassRule(base, [item('C1', 0), item('C2', 0), item('C3', 1)], 'luna-low');
    expect(v.pass).toBe(false);
    expect(v.regressions).toEqual([{ id: 'competition:C1', baseline: 'pass', candidate: 'fail' }]);
  });
  it('a missing, errored or fallback-answered item is a regression', () => {
    const v = applyPassRule(base, [item('C1', 1, { error: 'HTTP 500' }), item('C2', 0, { ev: usageEvent({ fallback: true, aModel: 'gpt-4o-mini' }) })], 'terra-low');
    expect(v.regressions.map((r) => r.candidate)).toEqual(['error: HTTP 500', 'answered by fallback gpt-4o-mini', 'missing']);
  });
  it('median TTFT over baseline + 1.5 s fails even with equal quality', () => {
    const slow = base.map((b) => ({ ...b, ttft_ms: 2500 }));
    const v = applyPassRule(base, slow, 'luna-medium');
    expect(v.pass).toBe(false);
    expect(v.reasons.join(' ')).toMatch(/median TTFT 2500 ms > baseline 900 ms \+ 1500 ms/);
  });
  it('unknown TTFT or untraced cost does not pass silently', () => {
    const v = applyPassRule(base, base.map((b) => ({ ...b, ttft_ms: null, usage: turnUsage([]) })), 'x');
    expect(v.pass).toBe(false);
    expect(v.reasons.join(' ')).toMatch(/without trace_usage/);
    expect(v.reasons.join(' ')).toMatch(/latency budget not established/);
  });
  it('a judge pass that becomes a judge fail is a regression even with equal deterministic score', () => {
    const b = [item('B1', 1, { suite: 'benchmark', judge: 'pass' })];
    const v = applyPassRule(b, [item('B1', 1, { suite: 'benchmark', judge: 'fail' })], 'luna-low');
    expect(v.regressions).toHaveLength(1);
  });
});

describe('summary and helpers', () => {
  it('summarizes quality, per-item cost, TTFT quantiles and nullable token totals', () => {
    const s = summarize('current', [item('C1', 1, { ttft_ms: 800 }), item('C2', 0, { ttft_ms: 1200 })]);
    expect(s.quality).toEqual({ score: 1, max: 2, pct: 50 });
    expect(s.ttft_ms).toEqual({ p50: 800, p95: 1200, missing: 0 });
    expect(s.tokens.cached).toBeNull();
    expect(s.cost.per_item_usd).toBeGreaterThan(0);
  });
  it('r10 scores pass 2 / partial 1 / fail 0', () => {
    expect([r10Score('pass').score, r10Score('partial').score, r10Score('fail').score]).toEqual([2, 1, 0]);
  });
  it('the judge must be another model family than every answer model', () => {
    expect(judgeFamilyConflict('claude-sonnet-5-5', ['gpt-4o', 'gpt-6-luna'])).toBeNull();
    expect(judgeFamilyConflict('gpt-6.1-terra', ['gpt-4o'])).toMatch(/same family \(openai\)/);
  });
  it('renders a table with the verdict per candidate and lists regressions', () => {
    const base = [item('C1', 1)];
    const cand = [item('C1', 0)];
    const md = comparisonMarkdown([summarize('current', base), summarize('luna-low', cand)], [applyPassRule(base, cand, 'luna-low')]);
    expect(md).toMatch(/\| current \|.*\| baseline \|/);
    expect(md).toMatch(/\| luna-low \|.*\| fail \|/);
    expect(md).toMatch(/competition:C1: pass → fail/);
  });
});

describe('planner fallback (Neon review 2026-12-13)', () => {
  it('a turn whose planner attempt failed is flagged, so a Claude arm planned by gpt-4o is not counted as the arm', () => {
    expect(turnUsage([{ ...usageEvent(), planner_fallback: true }]).planner_fallback).toBe(true);
    expect(turnUsage([usageEvent()]).planner_fallback).toBe(false);
    expect(turnUsage([]).planner_fallback).toBe(false);
  });
});

describe('turnUsage prices a research turn request by request (Dec 16 Haiku cost overstated)', () => {
  const req = { prompt_tokens: 60_000, completion_tokens: 1_000 };
  const sum = { prompt_tokens: 120_000, completion_tokens: 2_000 };
  const event = (answer: Record<string, unknown>) => [{ type: 'trace_usage', planner: null, answer: { provider: 'anthropic', model: 'claude-haiku-5-5', fallback: false, ...answer }, notices: ['engine:research_mode'] }];

  it('two 60k requests cost two short-tier requests, not one 120k long-tier request', () => {
    const u = turnUsage(event({ usage: sum, requests: [req, req] }));
    // 2 x (60,000 x $0.10 + 1,000 x $0.50) / 1M = $0.013 (one 120k request at the long tier would be $0.065).
    expect(u.cost_usd).toBeCloseTo(0.013, 6);
    expect(u.unpriced_steps).toBe(0);
    expect(u.prompt_tokens).toBe(120_000);
  });

  it('a summed usage over the tier with no per-request list is unpriced, never charged at the long rate', () => {
    const u = turnUsage(event({ usage: sum }));
    expect(u.cost_usd).toBe(0);
    expect(u.unpriced_steps).toBe(1);
  });

  it('an empty or unrecognised request entry is unknown: the research sum over the tier stays unpriced (Neon on #3590)', () => {
    for (const requests of [[req, {}], [{}, {}], [req, { foo: 1 }]]) {
      const u = turnUsage(event({ usage: sum, requests }));
      expect(u.cost_usd).toBe(0);
      expect(u.unpriced_steps).toBe(1);
    }
  });

  it('one real request over 100k keeps the long-tier price', () => {
    const big = { prompt_tokens: 120_000, completion_tokens: 2_000 };
    expect(turnUsage(event({ usage: big, requests: [big] })).cost_usd).toBeCloseTo((120_000 * 0.5 + 2_000 * 2.5) / 1e6, 6);
  });

  it('a standard-chat Haiku answer over 100k is ONE request: priced at the long tier, not unpriced (Codex on #3590)', () => {
    const u = turnUsage([{ type: 'trace_usage', planner: null, answer: { provider: 'anthropic', model: 'claude-haiku-5-5', usage: sum, fallback: false }, notices: [] }]);
    expect(u.cost_usd).toBeCloseTo((120_000 * 0.5 + 2_000 * 2.5) / 1e6, 6);
    expect(u.unpriced_steps).toBe(0);
  });

  it('a model without a tier prices its sum as before', () => {
    const u = turnUsage([{ type: 'trace_usage', planner: null, answer: { provider: 'openai', model: 'gpt-6-luna', usage: sum, fallback: false } }]);
    expect(u.cost_usd).toBeCloseTo((120_000 * 0.1 + 2_000 * 0.5) / 1e6, 6);
    expect(u.unpriced_steps).toBe(0);
  });
});
