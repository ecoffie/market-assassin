import { describe, expect, it } from 'vitest';
import { classifyFetch, estimateStratum, unknownReason, wilson, withUsability, UNKNOWN_REASONS, type UnknownReason } from './stamped-empty-sample';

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
  it('splits unknowns by cause: key/quota vs timeout vs 5xx vs network vs our own read', () => {
    expect(unknownReason({ error: 'noticedesc 401' })).toBe('key_401');
    expect(unknownReason({ error: 'noticedesc 403' })).toBe('key_403');
    expect(unknownReason({ error: 'noticedesc 429' })).toBe('quota_429');
    expect(unknownReason({ error: 'noticedesc 408' })).toBe('timeout');
    expect(unknownReason({ error: 'The operation was aborted due to timeout', errorName: 'TimeoutError' })).toBe('timeout');
    expect(unknownReason({ error: 'noticedesc 503' })).toBe('http_5xx');
    expect(unknownReason({ error: 'fetch failed' })).toBe('network');
    expect(unknownReason({ rowRead: true })).toBe('row_read');
    expect(unknownReason({ error: 'something odd' })).toBe('other');
  });
  it('every unknown classifyFetch produces has a named reason (never silently "other" for a status we know)', () => {
    for (const s of ['401', '403', '408', '429', '500', '502', '503', '504']) {
      const error = `noticedesc ${s}`;
      expect(classifyFetch({ error })).toBe('unknown');
      expect(unknownReason({ error })).not.toBe('other');
    }
  });
  it('a quota-starved stratum (key/quota share > 50%) prints no estimate', () => {
    const by = (o: Partial<Record<UnknownReason, number>>) =>
      ({ ...Object.fromEntries(UNKNOWN_REASONS.map((r) => [r, 0])), ...o }) as Record<UnknownReason, number>;
    const classes = [...Array(10).fill('text'), ...Array(20).fill('empty'), ...Array(70).fill('unknown')];
    const e = estimateStratum('active', 9_150, classes);
    const starved = withUsability(e, by({ quota_429: 40, key_401: 11, timeout: 19 }), 100);
    expect(starved.keyOrQuotaShare).toBeCloseTo(0.51);
    expect(starved.estimateUsable).toBe(false);
    expect(starved.estimatedWronglyClosed).toBeNull();
    expect(starved.textShare).toBeNull();
    // Exactly 50% is still usable; the counts are kept either way.
    const edge = withUsability(e, by({ quota_429: 50, timeout: 20 }), 100);
    expect(edge.estimateUsable).toBe(true);
    expect(edge.estimatedWronglyClosed).not.toBeNull();
    expect(starved.counts).toEqual(edge.counts);
  });
  it('no determined rows → not usable even with no key errors', () => {
    const r = withUsability(estimateStratum('active', 9_150, ['unknown']), { ...Object.fromEntries(UNKNOWN_REASONS.map((x) => [x, 0])), timeout: 1 } as Record<UnknownReason, number>, 1);
    expect(r.estimateUsable).toBe(false);
  });
  it('wilson bounds stay in [0,1]', () => {
    expect(wilson(0, 10).low).toBe(0);
    expect(wilson(10, 10).high).toBeLessThanOrEqual(1);
  });
});
