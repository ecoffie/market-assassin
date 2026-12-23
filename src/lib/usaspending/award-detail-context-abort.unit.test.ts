/**
 * fetchParentAwardContext cancels every upstream request it started when it gives up, and reports a timeout as a
 * timeout, including when the detail fetch's own retry gives up before the parent's outer timer (Reviewer B, #3608).
 * Uses the real fetchAwardDetailChecked so the per-attempt signal from withTimeout is in play.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PARENT_FETCH_TIMEOUT_MS, clearParentAwardCache, fetchParentAwardContext } from './award-detail-context';

const ID = 'CONT_IDV_ABORT_0001';
const PIID = 'ABORT0001';

/** A fetcher that never answers; it records each request's signal and rejects on abort like a real fetch. */
function hangingFetcher(opts: { rejectOnAbort?: boolean } = {}) {
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn((_input: unknown, init?: RequestInit) => {
    const s = init?.signal as AbortSignal;
    signals.push(s);
    return new Promise<Response>((_resolve, reject) => {
      if (opts.rejectOnAbort !== false) s.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
  }) as unknown as typeof fetch;
  return { fetcher, signals };
}

describe('fetchParentAwardContext cancels what it started', () => {
  beforeEach(() => {
    clearParentAwardCache();
    vi.stubEnv('MCP_EXTERNAL_CACHE', 'off');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('inner budget gives up before the outer timer (timeoutMs 3200): the stalled request is aborted and it reads as a timeout', async () => {
    const { fetcher, signals } = hangingFetcher({ rejectOnAbort: false });
    const pending = fetchParentAwardContext({ id: ID, piid: PIID }, { fetcher, timeoutMs: 3_200 });
    await vi.advanceTimersByTimeAsync(3_200);
    const ctx = await pending;
    expect(ctx).toMatchObject({ status: 'unknown', reason: 'unavailable: timeout after 3200ms' });
    expect(signals.length).toBe(1);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it("the first request keeps running beside the second (2026-12-23), and nothing is left open at the end (default budget)", async () => {
    const { fetcher, signals } = hangingFetcher({ rejectOnAbort: false });
    const pending = fetchParentAwardContext({ id: ID, piid: PIID }, { fetcher });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(signals.length).toBe(2);
    expect(signals[0]!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(PARENT_FETCH_TIMEOUT_MS - 3_000);
    const ctx = await pending;
    expect(ctx).toMatchObject({ status: 'unknown', reason: `unavailable: timeout after ${PARENT_FETCH_TIMEOUT_MS}ms` });
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('a fetcher that already failed with a non-timeout error is reported as that failure, not as a timeout', async () => {
    const fetcher = vi.fn(async () => { throw new Error('socket hang up'); }) as unknown as typeof fetch;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = await fetchParentAwardContext({ id: ID, piid: PIID }, { fetcher, timeoutMs: 3_200 });
    expect(ctx).toMatchObject({ status: 'unknown', reason: 'unavailable: detail error: socket hang up' });
  });
});
