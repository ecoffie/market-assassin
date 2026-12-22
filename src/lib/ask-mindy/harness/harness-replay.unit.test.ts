/**
 * The offline replay (scripts/eval/harness-replay.mts) must not count an evidence check as definitive when the saved
 * tool result was cut at the trace limit: an id past the cut looks invented (Codex review of #3411).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { replayTrace } from '../../../../scripts/eval/harness-replay.mts';

const base = {
  case_id: 'r10:R7', run: 1, at: '2026-12-13T12:00:00Z',
  ask: 'What did the VA pay per hour for janitorial work in Ohio last year?',
  answer: 'The order 36C25024P0999 paid $44.08 per hour.',
  verdict: { pass: true, failures: [] },
};

describe('harness replay: cut trace evidence', () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-13T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('counts an id check when the saved result is whole', () => {
    const r = replayTrace({ ...base, tools: [{ tool: 'search_past_contracts', status: 'success', result_excerpt: '{"piid":"36C25024P0001"}' }] });
    expect(r.violations.some((v) => v.includes('36C25024P0999'))).toBe(true);
    expect(r.unverifiable).toEqual([]);
  });
  it('moves the same check to not-counted when the saved result was cut', () => {
    const r = replayTrace({ ...base, tools: [{ tool: 'search_past_contracts', status: 'success', result_excerpt: '{"piid":"36C25024P0001"}', truncated: true }] });
    expect(r.violations.some((v) => v.includes('36C25024P0999'))).toBe(false);
    expect(r.unverifiable.some((v) => v.includes('36C25024P0999'))).toBe(true);
  });
  it('keeps answer-only checks definitive on a cut trace', () => {
    const r = replayTrace({ ...base, answer: 'Average rent about $2,500 a month; the record average is $2,500.40 a month.', tools: [{ tool: 'search_past_contracts', status: 'success', result_excerpt: '{}', truncated: true }] });
    expect(r.violations.some((v) => v.startsWith('rounded figure: '))).toBe(true);
  });
});
