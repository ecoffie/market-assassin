import { describe, expect, it } from 'vitest';
import { classifyFetch, estimateStratum, wilson } from './stamped-empty-sample';

describe('stamped-empty sample', () => {
  it('classifies outcomes; key problems and transients are unknown, never counted as empty', () => {
    expect(classifyFetch({ text: 'Statement of work…' })).toBe('text');
    expect(classifyFetch({ text: '   ' })).toBe('empty');
    expect(classifyFetch({ error: 'noticedesc 404' })).toBe('permanent');
    expect(classifyFetch({ error: 'noticedesc 503' })).toBe('unknown');
    expect(classifyFetch({ error: 'timeout' })).toBe('unknown');
    expect(classifyFetch({ error: 'noticedesc 401' })).toBe('unknown');
  });
  it('extrapolates the text share of DETERMINED rows only, with a Wilson interval', () => {
    const e = estimateStratum('inactive', 22_318, [...Array(30).fill('text'), ...Array(60).fill('empty'), ...Array(10).fill('unknown')]);
    expect(e.textShare).toBeCloseTo(30 / 90);
    expect(e.unknownShare).toBeCloseTo(10 / 100);
    expect(e.estimatedWronglyClosed!.point).toBe(Math.round((30 / 90) * 22_318));
    expect(e.estimatedWronglyClosed!.low).toBeLessThan(e.estimatedWronglyClosed!.point);
    expect(e.estimatedWronglyClosed!.high).toBeGreaterThan(e.estimatedWronglyClosed!.point);
  });
  it('all unknown → no estimate (unknown is never zero)', () => {
    expect(estimateStratum('active', 9_151, ['unknown', 'unknown']).estimatedWronglyClosed).toBeNull();
  });
  it('wilson bounds stay in [0,1]', () => {
    expect(wilson(0, 10).low).toBe(0);
    expect(wilson(10, 10).high).toBeLessThanOrEqual(1);
  });
});
