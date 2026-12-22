import { describe, it, expect } from 'vitest';
import { MIN_RETRY_MS, TimeoutError, withTimeout, withTimeoutRetry } from './with-timeout';

const never = () => new Promise<never>(() => {});

describe('withTimeout', () => {
  it('rejects with TimeoutError and aborts the signal', async () => {
    let seen: AbortSignal | undefined;
    await expect(withTimeout(20, (s) => { seen = s; return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(seen?.aborted).toBe(true);
  });
  it('passes a fast answer through', async () => {
    expect(await withTimeout(1_000, async () => 7)).toBe(7);
  });
});

describe('withTimeoutRetry', () => {
  it('retries once after a timeout and returns the second answer', async () => {
    let n = 0;
    const v = await withTimeoutRetry({ attemptMs: 20, deadline: Date.now() + 2_000 }, () => (++n === 1 ? never() : Promise.resolve('ok')));
    expect(v).toBe('ok');
    expect(n).toBe(2);
  });
  it('does not retry a non-timeout error', async () => {
    let n = 0;
    await expect(withTimeoutRetry({ attemptMs: 20, deadline: Date.now() + 2_000 }, () => { n++; return Promise.reject(new Error('boom')); })).rejects.toThrow('boom');
    expect(n).toBe(1);
  });
  it('does not start a retry with less than MIN_RETRY_MS left', async () => {
    let n = 0;
    await expect(withTimeoutRetry({ attemptMs: 50, deadline: Date.now() + MIN_RETRY_MS }, () => { n++; return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(n).toBe(1);
  });
  it('a spent budget fails at once', async () => {
    let n = 0;
    await expect(withTimeoutRetry({ attemptMs: 50, deadline: Date.now() - 1 }, () => { n++; return never(); })).rejects.toBeInstanceOf(TimeoutError);
    expect(n).toBe(0);
  });
});
