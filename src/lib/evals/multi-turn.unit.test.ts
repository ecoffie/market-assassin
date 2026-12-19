import { describe, expect, it } from 'vitest';
import { caseTurns, mergeTurns, type TurnResult } from './multi-turn';

const r = (o: Partial<TurnResult> = {}): TurnResult => ({ answer: 'a', evidence: [], error: null, cost_usd: 0.01, ttft_ms: 100, notices: ['engine:harness'], ...o });

describe('caseTurns', () => {
  it('single-turn case is just its prompt', () => {
    expect(caseTurns({ id: 'A', prompt: 'q' })).toEqual(['q']);
  });
  it('turns come first, oldest first, then the graded prompt', () => {
    expect(caseTurns({ id: 'A', prompt: 'now Georgia', turns: ['janitorial at the VA', 'only small business'] })).toEqual(['janitorial at the VA', 'only small business', 'now Georgia']);
  });
  it('resolves a follow_up_of chain from the pool format', () => {
    const byId = new Map([['P1', { id: 'P1', prompt: 'one' }], ['P2', { id: 'P2', prompt: 'two', follow_up_of: 'P1' }]]);
    expect(caseTurns({ id: 'P3', prompt: 'three', follow_up_of: 'P2' }, byId)).toEqual(['one', 'two', 'three']);
  });
  it('refuses a missing parent, a loop, empty turns and both forms at once', () => {
    expect(() => caseTurns({ id: 'X', prompt: 'q', follow_up_of: 'nope' })).toThrow(/not in the prompt file/);
    const loop = new Map([['L1', { id: 'L1', prompt: 'a', follow_up_of: 'L2' }], ['L2', { id: 'L2', prompt: 'b', follow_up_of: 'L1' }]]);
    expect(() => caseTurns(loop.get('L1')!, loop)).toThrow(/loops/);
    expect(() => caseTurns({ id: 'E', prompt: 'q', turns: [' '] })).toThrow(/non-empty/);
    expect(() => caseTurns({ id: 'B', prompt: 'q', turns: ['a'], follow_up_of: 'A' })).toThrow(/not both/);
    expect(() => caseTurns({ id: 'B0', prompt: 'q', turns: [], follow_up_of: 'A' })).toThrow(/not both/);
  });
});

describe('mergeTurns', () => {
  it('grades the last answer with every turn\'s evidence and the session cost', () => {
    const m = mergeTurns([r({ answer: 'first', evidence: ['e1'], cost_usd: 0.01, ttft_ms: 900 }), r({ answer: 'last', evidence: ['e2'], cost_usd: 0.02, ttft_ms: 300 })]);
    expect(m).toMatchObject({ answer: 'last', evidence: ['e1', 'e2'], error: null, ttft_ms: 300, turn_count: 2 });
    expect(m.cost_usd).toBeCloseTo(0.03);
  });
  it('an unmeasured turn makes the session cost unmeasured, never a smaller number', () => {
    expect(mergeTurns([r({ cost_usd: null }), r()]).cost_usd).toBeNull();
  });
  it('an earlier failed turn is the record\'s error', () => {
    expect(mergeTurns([r({ error: 'HTTP 500' }), r()]).error).toBe('turn 1 of 2: HTTP 500');
    expect(mergeTurns([r({ error: 'HTTP 500' })]).error).toBe('HTTP 500');
    expect(mergeTurns([]).error).toBe('no turns ran');
  });
});
