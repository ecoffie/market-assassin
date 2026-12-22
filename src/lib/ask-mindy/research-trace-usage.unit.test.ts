import { describe, it, expect } from 'vitest';
import { researchTraceUsage, researchUsage, RESEARCH_ENGINE_NOTICE, researchSkippedForStaging, runResearchLoop, describeResearchError } from './research-mode';
import { turnUsage } from '@/lib/chat/eval/eval-run';
import { addUsage } from '@/lib/llm/usage-normalize';
import { turnCost } from '@/lib/evals/inapp-arm';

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

describe('a timed-out research request marks the per-request list incomplete (Codex on #3384)', () => {
  const tool = { name: 'find_opportunities', description: 'd', input_schema: { type: 'object' } };
  const loopArgs = { model: 'm', system: 's', conversation: [{ role: 'user' as const, content: 'Assess the market.' }], tools: [tool], execute: async () => [] };

  it('step 1 times out, the forced step answers: requests holds a null and the trace omits answer.requests', async () => {
    let n = 0;
    const create = async () => {
      n++;
      if (n === 1) throw new Error('Request timed out.');
      return { content: [{ type: 'text', text: 'Answer.' }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } };
    };
    const loop = await runResearchLoop({ ...loopArgs, client: { messages: { create } } as never });
    expect(loop).toMatchObject({ stop: 'deadline', text: 'Answer.' });
    expect(n).toBe(2);
    expect(loop.requests).toHaveLength(2);
    expect(loop.requests[0]).toBeNull();
    const ev = researchTraceUsage('claude-opus-5-5', researchUsage(loop.usage), loop.stop, [], loop.requests.map((r) => (r ? researchUsage(r) : null)));
    expect(ev.answer).not.toHaveProperty('requests');
  });

  it('a request lost without an HTTP response carries a null in the failure progress', async () => {
    let n = 0;
    const create = async () => {
      n++;
      if (n === 1) return { content: [{ type: 'tool_use', id: 't1', name: 'find_opportunities', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } };
      throw Object.assign(new Error('connection reset'), { status: undefined });
    };
    const err = await runResearchLoop({ ...loopArgs, client: { messages: { create } } as never, execute: async (cs) => cs.map((c) => ({ id: c.id, content: 'ok' })) }).catch((e) => e);
    const progress = describeResearchError(err).progress;
    expect(progress?.requests).toEqual([{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, null]);
  });
});

describe('a null request makes the research turn unpriced, never understated (Gemini review of #3424)', () => {
  const measured = { input: 10_000, cacheRead: 0, cacheWrite: 0, output: 2_000 };

  it('requests holding a null: usage is null, turnUsage counts the step unpriced and turnCost is null', () => {
    const ev = researchTraceUsage('claude-opus-5-5', researchUsage(measured), 'deadline', [], [researchUsage(measured), null]);
    expect(ev.answer.usage).toBeNull();
    expect(ev.answer).not.toHaveProperty('requests');
    const events = [ev as unknown as Record<string, unknown>];
    expect(turnUsage(events).unpriced_steps).toBeGreaterThan(0);
    expect(turnCost(events)).toBeNull();
  });

  it('a lone null request is unpriced too', () => {
    const ev = researchTraceUsage('claude-opus-5-5', undefined, 'error', [], [null]);
    const events = [ev as unknown as Record<string, unknown>];
    expect(turnUsage(events).unpriced_steps).toBeGreaterThan(0);
    expect(turnCost(events)).toBeNull();
  });

  it('control: every request measured keeps usage and prices the turn', () => {
    const r = researchUsage(measured);
    const ev = researchTraceUsage('claude-opus-5-5', addUsage(r, r), 'end_turn', [], [r, r]);
    const events = [ev as unknown as Record<string, unknown>];
    expect(ev.answer.usage).not.toBeNull();
    expect(turnUsage(events).unpriced_steps).toBe(0);
    expect(turnCost(events)).toBeGreaterThan(0);
  });
});

describe('route wiring: both research cost-log rows carry the per-request list (Neon on #3590)', () => {
  it('research_mode and research_mode_failed pass requests to recordLlmUsage', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../app/api/app/chat/route.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/job: 'research_mode', [^\n]*requests: loop\.requests\.map\(\(r\) => \(r \? researchUsage\(r\) : null\)\)/);
    expect(src).toMatch(/job: 'research_mode_failed', [^\n]*requests: failure\.progress\.requests\?\.map\(\(r\) => \(r \? researchUsage\(r\) : null\)\)/);
  });
});
