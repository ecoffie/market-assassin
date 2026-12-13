/**
 * #3424: trace_usage.planner.usage covers every planner request that may have been billed, not only the successful
 * ones. A failed attempt's known usage on the answering model is added; an unknown one, or one on another model, makes
 * the planner usage null (unpriced in turnUsage), never an understated sum.
 */
import { describe, it, expect } from 'vitest';
import { plannerTraceStep } from './output-call-trace';
import { turnUsage } from './eval/eval-run';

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
