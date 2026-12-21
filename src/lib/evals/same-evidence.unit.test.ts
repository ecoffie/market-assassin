import { describe, expect, it } from 'vitest';
import { poolEvidence, renderEvidence, sameEvidenceUserMessage, writerInputsSha256 } from './same-evidence';

const c = (tool: string, args: unknown, r: string, extra: object = {}) => ({ tool, args, result_excerpt: r, ...extra });

describe('same-evidence pool', () => {
  it('keeps one copy of a call both arms made, and names both arms', () => {
    const { calls } = poolEvidence({ haiku: [c('find_opportunities', { query: 'x' }, 'R1')], fable: [c('find_opportunities', { query: 'x' }, 'R1'), c('get_award_detail', { piid: 'A' }, 'R2')] });
    expect(calls.map((x) => [x.tool, x.from])).toEqual([['find_opportunities', ['fable', 'haiku']], ['get_award_detail', ['fable']]]);
  });
  it('is the same whatever order the arms or calls come in (key order in args too)', () => {
    const a = poolEvidence({ h: [c('t2', { b: 1, a: 2 }, 'y'), c('t1', {}, 'x')], f: [c('t3', {}, 'z')] });
    const b = poolEvidence({ f: [c('t3', {}, 'z')], h: [c('t1', {}, 'x'), c('t2', { a: 2, b: 1 }, 'y')] });
    expect(renderEvidence(a.calls)).toBe(renderEvidence(b.calls));
  });
  it('a failed or empty call is never evidence', () => {
    const { calls } = poolEvidence({ h: [c('t', {}, 'ERROR boom', { tool_error: true }), c('u', {}, '  '), c('v', {}, 'ok')] });
    expect(calls.map((x) => x.tool)).toEqual(['v']);
  });
  it('cuts long results and stops at the total cap, and says so', () => {
    const { calls, cut, dropped } = poolEvidence({ h: [c('a', {}, 'x'.repeat(50)), c('b', {}, 'y'.repeat(50)), c('c', {}, 'z')] }, { perResult: 30, total: 50 });
    expect(calls.map((x) => x.result_excerpt.length)).toEqual([30, 20]);
    expect(calls.every((x) => x.truncated)).toBe(true);
    expect([cut, dropped]).toEqual([2, 1]);
    expect(renderEvidence(calls)).toMatch(/result cut short/);
  });
  it('the message carries the question, the attachment and every result', () => {
    const { calls } = poolEvidence({ h: [c('find_opportunities', { q: 1 }, 'W9126G27RA009')] });
    const m = sameEvidenceUserMessage('Plan please.', '\n\n--- Attached file: cap.txt ---\nhello', calls);
    expect(m).toMatch(/^Plan please\.\n\n--- Attached file: cap\.txt ---\nhello/);
    expect(m).toMatch(/### \[1\] find_opportunities \{"q":1\}\nW9126G27RA009/);
  });

  it('under the total cap, calls both arms made are kept before one arm\'s extras (review of #3534)', () => {
    const shared = c('search_past_contracts', { q: 1 }, 'x'.repeat(10));
    const pool = poolEvidence({ a: [c('a_tool', {}, 'y'.repeat(10)), shared], b: [shared] }, { perResult: 100, total: 10 });
    expect(pool.calls.map((x) => x.tool)).toEqual(['search_past_contracts']);
    expect(pool.dropped).toBe(1);
  });

  it('the writer-inputs fingerprint changes with any input and not with key order', () => {
    const base = { system: 's', user: 'u', model: 'm', effort: 'high', ledger: false };
    expect(writerInputsSha256(base)).toBe(writerInputsSha256({ ledger: false, effort: 'high', model: 'm', user: 'u', system: 's' }));
    expect(writerInputsSha256({ ...base, user: 'u2' })).not.toBe(writerInputsSha256(base));
  });
});
