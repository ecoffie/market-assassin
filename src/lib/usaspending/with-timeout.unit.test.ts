import { describe, it, expect } from 'vitest';
import { MIN_RETRY_MS, TimeoutError, withHedge, withTimeout } from './with-timeout';

const never = () => new Promise<never>(() => {});

/** Like a real fetch: rejects with AbortError synchronously inside abort(), before any timer callback continues. */
const abortAwareFetcher = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
  });

describe('withTimeout', () => {
  it('rejects with TimeoutError, not AbortError, when the fetcher rejects synchronously on abort', async () => {
    let seen: AbortSignal | undefined;
    await expect(withTimeout(20, (s) => { seen = s; return abortAwareFetcher(s); })).rejects.toBeInstanceOf(TimeoutError);
    expect(seen?.aborted).toBe(true);
  });
  it('rejects with TimeoutError and aborts the signal', async () => {
    let seen: AbortSignal | undefined;
    await expect(withTimeout(20, (s) => { seen = s; return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(seen?.aborted).toBe(true);
  });
  it('passes a fast answer through', async () => {
    expect(await withTimeout(1_000, async () => 7)).toBe(7);
  });
  it.each([0, -5, Number.NaN])('fails fast with TimeoutError and never starts the step when ms is %s', async (ms) => {
    let ran = false;
    const err = await withTimeout(ms, async () => { ran = true; return 7; }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TimeoutError);
    expect(ran).toBe(false);
  });
  it('names its error TimeoutError (so name-based checks read it as a timeout)', async () => {
    const err = await withTimeout(10, () => never()).catch((e: unknown) => e);
    expect((err as Error).name).toBe('TimeoutError');
  });
});

const after = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));
const hedge = (over: Partial<{ hedgeAfterMs: number; deadline: number }> = {}) =>
  ({ hedgeAfterMs: 20, deadline: Date.now() + 2_000, accept: (v: string) => v !== '403', ...over });

describe('withHedge', () => {
  it('a slow first attempt still wins when it answers: it is not abandoned at the hedge (2026-12-23)', async () => {
    let n = 0;
    expect(await withHedge(hedge(), () => (++n === 1 ? after(80, 'first') : never()))).toBe('first');
    expect(n).toBe(2);
  });
  it('a hung first attempt is covered by the second', async () => {
    let n = 0;
    const signals: AbortSignal[] = [];
    expect(await withHedge(hedge(), (s) => { signals.push(s); return ++n === 1 ? never() : Promise.resolve('second'); })).toBe('second');
    expect(signals.every((s) => s.aborted)).toBe(true); // the loser is cancelled
  });
  it('a fast refusal never beats an attempt still in flight, and is returned only when nothing better comes', async () => {
    let n = 0;
    expect(await withHedge(hedge(), () => (++n === 1 ? after(80, 'good') : Promise.resolve('403')))).toBe('good');
    n = 0;
    expect(await withHedge(hedge(), () => (++n === 1 ? after(60, '403') : Promise.resolve('403')))).toBe('403');
  });
  it('an answer or an error before the hedge is final: one request', async () => {
    let n = 0;
    expect(await withHedge(hedge(), async () => { n++; return '403'; })).toBe('403');
    await expect(withHedge(hedge(), async () => { n++; throw new Error('boom'); })).rejects.toThrow('boom');
    expect(n).toBe(2);
  });
  it('sends at most two requests and gives up at the deadline, cancelling both', async () => {
    const signals: AbortSignal[] = [];
    await expect(withHedge(hedge({ deadline: Date.now() + MIN_RETRY_MS + 60 }), (s) => { signals.push(s); return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });
  it('sends no second request with less than MIN_RETRY_MS left', async () => {
    let n = 0;
    await expect(withHedge(hedge({ deadline: Date.now() + 100 }), () => { n++; return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(n).toBe(1);
  });
});
