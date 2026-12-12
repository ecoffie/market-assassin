import { describe, it, expect } from 'vitest';
import { researchTraceUsage, researchUsage, RESEARCH_ENGINE_NOTICE, researchSkippedForStaging } from './research-mode';
import { turnUsage } from '@/lib/chat/eval/eval-run';
import { addUsage } from '@/lib/llm/usage-normalize';

describe('research turn trace_usage (eval runners can price research mode and see who answered)', () => {
  it('reports the research model as the answer step, summed usage, and the research engine notice', () => {
    const loop = researchUsage({ input: 10_000, cacheRead: 80_000, cacheWrite: 5_000, output: 3_000 });
    const rewrite = { prompt_tokens: 4_000, completion_tokens: 1_500 };
    const ev = researchTraceUsage('claude-opus-5-5', addUsage(loop, rewrite), 'end_turn', ['staging_model_config:research-opus-5.5']);
    expect(ev.notices).toEqual(['staging_model_config:research-opus-5.5', RESEARCH_ENGINE_NOTICE]);
    const u = turnUsage([ev as unknown as Record<string, unknown>]);
    expect(u.answer_model).toBe('claude-opus-5-5');
    expect(u.answer_provider).toBe('anthropic');
    expect(u.fallback).toBe(false);
    expect(u.prompt_tokens).toBe(99_000);
    expect(u.completion_tokens).toBe(4_500);
    expect(u.cached_tokens).toBe(80_000);
    expect(u.cost_usd).toBeGreaterThan(0);
    expect(u.unpriced_steps).toBe(0);
  });

  it('no reported usage leaves the turn unpriced (unmeasured), never $0 complete', () => {
    const u = turnUsage([researchTraceUsage('claude-opus-5-5', undefined, 'error', []) as unknown as Record<string, unknown>]);
    expect(u.answer_model).toBe('claude-opus-5-5');
    expect(u.unpriced_steps).toBeGreaterThan(0);
  });
});

describe('research skip for standard-path benchmark arms (preview staging configs only)', () => {
  it('skips research for a standard-path config; keeps it for research-* arms, current, and no config', () => {
    for (const n of ['terra-low', 'luna-medium', 'haiku-5.5-medium', 'opus-5.5-high', 'current-fixed-tools']) expect(researchSkippedForStaging(n)).toBe(true);
    for (const n of ['research-opus-5.5', 'research-haiku-5.5', 'current', null, undefined, '']) expect(researchSkippedForStaging(n)).toBe(false);
  });
});
