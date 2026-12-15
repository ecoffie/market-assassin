import { describe, it, expect } from 'vitest';
import { longestOutputs, longestOutputLines, RESEARCH_ENGINE_NOTICE as LONGEST_RESEARCH_NOTICE, type TracedTurn } from './longest-output';
import { outputCall } from '../output-call-trace';
import { researchTraceUsage, RESEARCH_ENGINE_NOTICE } from '@/lib/ask-mindy/research-mode';

/**
 * #3331 guard input: the Ask Mindy eval reports each answering model's longest output per step with the ceiling the
 * route sent, so the model-output-ceilings.json entry for a new slot default comes from a run Eric already does.
 */

const call = (model: string, completion_tokens: number | null, max_tokens = 1024, finish_reason: string | null = 'tool_calls') => ({ model, completion_tokens, max_tokens, finish_reason });
const ev = (o: { planner?: unknown; answer?: unknown }) => ({ type: 'trace_usage', planner: o.planner ?? null, answer: o.answer ?? null, notices: [] });
const answer = (model: string, completion: number | null, extra: Record<string, unknown> = {}) => ({
  provider: 'openai', model, usage: completion === null ? undefined : { prompt_tokens: 3000, completion_tokens: completion }, fallback: false, finish_reason: 'stop', max_tokens: 2048, ...extra,
});
const planner = (model: string, calls: unknown[]) => ({ provider: 'openai', model, usage: { prompt_tokens: 1, completion_tokens: 1 }, calls });
const turn = (id: string, ...events: Array<Record<string, unknown>>): TracedTurn => ({ id, events });

describe('longestOutputs', () => {
  it('mixed models: longest per model and step, turns counted, the ceiling the route sent', () => {
    const r = longestOutputs([
      turn('r10:R1', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 300), call('gpt-6.1-terra', 640)]), answer: answer('gpt-6.1-terra', 900) })),
      turn('r10:R2', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 410)]), answer: answer('gpt-6.1-terra', 1500) })),
      turn('comp:C1', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 200)]), answer: answer('gpt-4o-mini', 700, { fallback: true }) })),
    ]);
    expect(r.untraced_turns).toBe(0);
    expect(r.rows.map((x) => [x.step, x.model, x.longest_tokens, x.turns, x.ceiling_tokens, x.fallback_turns])).toEqual([
      // Planner: the longest SINGLE call (640), not the turn's sum over rounds (940).
      ['planner', 'gpt-6.1-terra', 640, 3, 1024, 0],
      ['answer', 'gpt-4o-mini', 700, 1, 2048, 1],
      ['answer', 'gpt-6.1-terra', 1500, 2, 2048, 0],
    ]);
    expect(longestOutputLines(r)).toEqual([
      'longest output planner gpt-6.1-terra: 640 tokens over 3 turns; ceiling 1024',
      'longest output answer gpt-4o-mini: 700 tokens over 1 turns; ceiling 2048 · 1 answered as fallback',
      'longest output answer gpt-6.1-terra: 1500 tokens over 2 turns; ceiling 2048',
    ]);
  });

  it('a planner call on another model (round-1 fallback) is its own row', () => {
    const r = longestOutputs([turn('a', ev({ planner: planner('gpt-6-luna', [call('gpt-6.1-terra', 100), call('gpt-6-luna', 220)]), answer: answer('gpt-6-luna', 10) }))]);
    expect(r.rows.filter((x) => x.step === 'planner').map((x) => [x.model, x.longest_tokens])).toEqual([['gpt-6-luna', 220], ['gpt-6.1-terra', 100]]);
  });

  it('a turn without usage makes that model unknown, never 0; other models stay measured', () => {
    const r = longestOutputs([
      turn('a', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 300)]), answer: answer('gpt-6.1-terra', 900) })),
      turn('b', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', null)]), answer: answer('gpt-6.1-terra', null) })),
      turn('c', ev({ answer: answer('gpt-6-luna', 400) })),
    ]);
    const row = (step: string, model: string) => r.rows.find((x) => x.step === step && x.model === model)!;
    expect(row('planner', 'gpt-6.1-terra')).toMatchObject({ longest_tokens: null, longest_measured_tokens: 300, unmeasured_turns: 1, turns: 2 });
    expect(row('answer', 'gpt-6.1-terra')).toMatchObject({ longest_tokens: null, longest_measured_tokens: 900, unmeasured_turns: 1 });
    expect(row('answer', 'gpt-6-luna')).toMatchObject({ longest_tokens: 400, unmeasured_turns: 0 });
    expect(longestOutputLines(r)).toContain('longest output answer gpt-6.1-terra: unknown over 2 turns; ceiling 2048 · longest measured 900 (not complete) · 1 turn(s) without usage');
  });

  it('`usage: {}` (no tokens at all) is unmeasured, same rule as turnUsage', () => {
    const r = longestOutputs([turn('a', ev({ answer: { ...answer('gpt-6-luna', null), usage: {} } }))]);
    expect(r.rows[0].longest_tokens).toBeNull();
  });

  it('a planner traced without per-call output (an older preview) is unknown, never its summed usage', () => {
    const r = longestOutputs([turn('a', ev({ planner: { provider: 'openai', model: 'gpt-4o', usage: { prompt_tokens: 9, completion_tokens: 50 } }, answer: answer('gpt-4o', 10) }))]);
    expect(r.rows[0]).toMatchObject({ step: 'planner', model: 'gpt-4o', longest_tokens: null, calls_not_traced_turns: 1, ceiling_tokens: null });
    expect(longestOutputLines(r)[0]).toBe('longest output planner gpt-4o: unknown over 1 turns; ceiling unknown · 1 turn(s) without usage (1 planner without per-call trace: preview predates it)');
  });

  it('a turn with no trace_usage at all makes every longest unknown (its model cannot be known)', () => {
    const r = longestOutputs([turn('a', ev({ answer: answer('gpt-6-luna', 400) })), turn('b')]);
    expect(r.untraced_turns).toBe(1);
    expect(r.rows[0]).toMatchObject({ longest_tokens: null, longest_measured_tokens: 400 });
    expect(longestOutputLines(r).at(-1)).toBe('longest output: 1 turn(s) without trace_usage (model unknown), so every longest is unknown');
  });

  it('a call that stopped at its ceiling is flagged with its case id (OpenAI length, Anthropic max_tokens)', () => {
    const r = longestOutputs([
      turn('r10:R4', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 1024, 1024, 'length')]), answer: answer('gpt-6.1-terra', 2048, { finish_reason: 'length' }) })),
      turn('comp:C9', ev({ planner: planner('claude-opus-5-5', [call('claude-opus-5-5', 5000, 5000, 'max_tokens')]), answer: answer('gpt-6.1-terra', 100) })),
    ]);
    const row = (step: string, model: string) => r.rows.find((x) => x.step === step && x.model === model)!;
    expect(row('planner', 'gpt-6.1-terra').ceiling_hits).toEqual([{ id: 'r10:R4', ceiling_tokens: 1024 }]);
    expect(row('planner', 'claude-opus-5-5').ceiling_hits).toEqual([{ id: 'comp:C9', ceiling_tokens: 5000 }]);
    expect(row('answer', 'gpt-6.1-terra').ceiling_hits).toEqual([{ id: 'r10:R4', ceiling_tokens: 2048 }]);
    expect(longestOutputLines(r)).toContain('longest output answer gpt-6.1-terra: 2048 tokens over 2 turns; ceiling 2048 · 1 stopped at the ceiling: r10:R4');
  });

  it('different ceilings (planner 1024, 4096 with create_document) are reported per ceiling; a missing one is unknown', () => {
    const r = longestOutputs([
      turn('a', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 700, 1024)]), answer: answer('gpt-6.1-terra', 5) })),
      turn('b', ev({ planner: planner('gpt-6.1-terra', [call('gpt-6.1-terra', 2600, 4096)]), answer: { ...answer('gpt-6.1-terra', 6), max_tokens: undefined } })),
    ]);
    const p = r.rows.find((x) => x.step === 'planner')!;
    expect(p).toMatchObject({ longest_tokens: 2600, ceiling_tokens: null, by_ceiling: [{ ceiling_tokens: 1024, longest_tokens: 700, calls: 1 }, { ceiling_tokens: 4096, longest_tokens: 2600, calls: 1 }] });
    expect(longestOutputLines(r)).toEqual([
      'longest output planner gpt-6.1-terra: 2600 tokens over 2 turns; ceiling 1024/4096 (longest 700 at 1024, longest 2600 at 4096)',
      'longest output answer gpt-6.1-terra: 6 tokens over 2 turns; ceiling 2048/unknown (longest 5 at 2048)',
    ]);
  });

  it('the last trace_usage event of a turn is its report (as in turnUsage)', () => {
    const r = longestOutputs([turn('a', ev({ answer: answer('gpt-4o', 99) }), ev({ answer: answer('gpt-4o', 7) }))]);
    expect(r.rows[0].longest_tokens).toBe(7);
  });
});

describe('outputCall (route trace helper)', () => {
  it('reads OpenAI completion_tokens + finish_reason, Anthropic output_tokens + stop_reason; missing usage is null', () => {
    expect(outputCall('openai', 'gpt-6.1-terra', { choices: [{ finish_reason: 'length' }], usage: { completion_tokens: 1024 } }, 1024))
      .toEqual({ model: 'gpt-6.1-terra', completion_tokens: 1024, max_tokens: 1024, finish_reason: 'length' });
    expect(outputCall('anthropic', 'claude-opus-5-5', { stop_reason: 'max_tokens', usage: { output_tokens: 4000 } }, 4000))
      .toEqual({ model: 'claude-opus-5-5', completion_tokens: 4000, max_tokens: 4000, finish_reason: 'max_tokens' });
    expect(outputCall('openai', 'gpt-4o', { choices: [{}] }, 4096)).toEqual({ model: 'gpt-4o', completion_tokens: null, max_tokens: 4096, finish_reason: null });
  });
});

describe('research turns: answer.usage is the SUM of the turn\'s requests (Codex on #3409)', () => {
  const req = (completion_tokens: number) => ({ prompt_tokens: 20_000, completion_tokens });
  it('the notice literal matches research-mode', () => {
    expect(LONGEST_RESEARCH_NOTICE).toBe(RESEARCH_ENGINE_NOTICE);
  });

  it('requests [300, 900] summed to 1200: longest is 900, the longest single request', () => {
    const e = researchTraceUsage('claude-opus-5-5', { prompt_tokens: 40_000, completion_tokens: 1200 }, 'done', [], [req(300), req(900)]);
    const r = longestOutputs([turn('rs:1', e as unknown as Record<string, unknown>)]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ step: 'answer', model: 'claude-opus-5-5', longest_tokens: 900, turns: 1, unmeasured_turns: 0 });
  });

  it('a research turn without a per-request list: longest unknown, never the 1200 sum', () => {
    const e = researchTraceUsage('claude-opus-5-5', { prompt_tokens: 40_000, completion_tokens: 1200 }, 'done', [], [req(300), null]);
    expect((e.answer as Record<string, unknown>).requests).toBeUndefined();
    const r = longestOutputs([turn('rs:2', e as unknown as Record<string, unknown>)]);
    expect(r.rows[0]).toMatchObject({ longest_tokens: null, longest_measured_tokens: null, unmeasured_turns: 1 });
    expect(longestOutputLines(r)[0]).toMatch(/^longest output answer claude-opus-5-5: unknown over 1 turns/);
  });
});
