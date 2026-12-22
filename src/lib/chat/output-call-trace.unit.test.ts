/**
 * #3424: trace_usage.planner.usage covers every planner request that may have been billed, not only the successful
 * ones. A failed attempt's known usage on the answering model is added; an unknown one, or one on another model, makes
 * the planner usage null (unpriced in turnUsage), never an understated sum.
 */
import { describe, it, expect } from 'vitest';
import { plannerTraceStep } from './output-call-trace';
import { turnUsage } from './eval/eval-run';
import { turnCost } from '@/lib/evals/inapp-arm';

const u = (prompt_tokens: number, completion_tokens: number) => ({ prompt_tokens, completion_tokens, cached_input_tokens: null, cache_write_tokens: null, cache_write_1h_tokens: null, reasoning_tokens: null });

describe('plannerTraceStep: failed billed attempts', () => {
  it('no failed attempt: the successful usage, unchanged', () => {
    expect(plannerTraceStep('openai', 'gpt-4o', u(10, 5), [])).toEqual({ provider: 'openai', model: 'gpt-4o', usage: u(10, 5), calls: [] });
  });

  it('a cut-off attempt on the answering model (e.g. round 2) is added to the planner usage', () => {
    expect(plannerTraceStep('openai', 'gpt-4o', u(10, 5), [], [{ model: 'gpt-4o', usage: u(20, 1024) }])?.usage).toEqual(u(30, 1029));
  });

  it('a failed attempt with unknown usage (timeout) makes the planner usage null: the turn prices as partial', () => {
    const step = plannerTraceStep('openai', 'gpt-4o', u(10, 5), [], [{ model: 'gpt-4o', usage: null }]);
    expect(step?.usage).toBeNull();
    const t = turnUsage([{ planner: step, answer: { provider: 'openai', model: 'gpt-4o', usage: u(100, 50) } }]);
    expect(t.unpriced_steps).toBe(1);
  });

  it('a billed attempt on another model cannot be priced at the answering model\'s rates: usage null', () => {
    expect(plannerTraceStep('openai', 'gpt-4o', u(10, 5), [], [{ model: 'claude-opus-5-5', usage: u(10, 1024) }])?.usage).toBeNull();
  });

  it('no planner answered: unchanged (calls kept, usage null)', () => {
    const call = { model: 'claude-opus-5-5', completion_tokens: 1024, max_tokens: 1024, finish_reason: 'max_tokens' };
    expect(plannerTraceStep('', '', null, [call], [{ model: 'claude-opus-5-5', usage: u(10, 1024) }])).toEqual({ provider: null, model: null, usage: null, calls: [call] });
  });
});

describe('plannerTraceStep: unmeasured usage is unpriced, never partial or zero (Gemini review of #3424)', () => {
  const answer = { provider: 'openai', model: 'gpt-4o', usage: u(100, 50) };

  it('no planner answered, but a possibly-billed attempt failed and no call returned output: an unpriced planner step, not null', () => {
    const step = plannerTraceStep('', '', null, [], [{ model: 'gpt-4o', usage: null }]);
    expect(step).toEqual({ provider: null, model: null, usage: null, calls: [] });
    const event = { planner: step, answer };
    expect(turnUsage([event]).unpriced_steps).toBe(1);
    expect(turnCost([event])).toBeNull();
  });

  it('no planner answered, a failed attempt with known usage: still an unpriced step', () => {
    const step = plannerTraceStep('', '', null, [], [{ model: 'gpt-4o', usage: u(20, 1024) }]);
    expect(step).toEqual({ provider: null, model: null, usage: null, calls: [] });
    expect(turnUsage([{ planner: step, answer }]).unpriced_steps).toBe(1);
    expect(turnCost([{ planner: step, answer }])).toBeNull();
  });

  it('no planner attempt at all: still no planner step', () => {
    expect(plannerTraceStep('', '', null, [], [])).toBeNull();
  });

  it('a successful reply with no usage plus a failed attempt\'s usage is null, not the failed attempt\'s partial figure', () => {
    const step = plannerTraceStep('openai', 'gpt-4o', null, [], [{ model: 'gpt-4o', usage: u(20, 1024) }]);
    expect(step?.usage).toBeNull();
    const event = { planner: step, answer };
    expect(turnUsage([event]).unpriced_steps).toBe(1);
    expect(turnCost([event])).toBeNull();
  });

  it('a successful reply with empty usage ({} = 0 tokens) plus a failed attempt\'s usage is null', () => {
    const step = plannerTraceStep('openai', 'gpt-4o', {}, [], [{ model: 'gpt-4o', usage: u(20, 1024) }]);
    expect(step?.usage).toBeNull();
    expect(turnCost([{ planner: step, answer }])).toBeNull();
  });

  it('a failed attempt with empty usage ({} = 0 tokens) makes the planner usage null, not a free call', () => {
    const step = plannerTraceStep('openai', 'gpt-4o', u(10, 5), [], [{ model: 'gpt-4o', usage: {} }]);
    expect(step?.usage).toBeNull();
    const event = { planner: step, answer };
    expect(turnUsage([event]).unpriced_steps).toBe(1);
    expect(turnCost([event])).toBeNull();
  });

  it('control: every attempt measured on the answering model still sums and prices', () => {
    const step = plannerTraceStep('openai', 'gpt-4o', u(10, 5), [], [{ model: 'gpt-4o', usage: u(20, 1024) }]);
    expect(step?.usage).toEqual(u(30, 1029));
    const event = { planner: step, answer };
    expect(turnUsage([event]).unpriced_steps).toBe(0);
    expect(turnCost([event])).toBeGreaterThan(0);
  });
});
