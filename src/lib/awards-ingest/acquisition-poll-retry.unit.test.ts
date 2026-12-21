/**
 * Run 50660891377 (2026-12-20): one status poll hit `fetch failed` ~30 s into the weekly ingest and the whole run
 * ended before USAspending had built the file. Transient failures are now retried; real errors still fail at once.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_CONSECUTIVE_STATUS_FAILURES,
  TransientHttpError,
  describeFetchError,
  downloadWithRetry,
  isTransientFetchError,
  pollBulkDownloadUntilReady,
  maxPollIterations as maxPollIterationsFor,
} from './acquisition-poll';

// The shape Node's fetch (undici) throws on a dropped connection.
const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET', message: 'other side closed' } });
const poll = (fetchStatus: () => Promise<{ status: string; total_rows?: number; file_url?: string }>, log?: (m: string) => void) =>
  pollBulkDownloadUntilReady({
    statusUrl: 'https://api.usaspending.gov/api/v2/download/status?file_name=x.zip',
    initialFileUrl: 'https://files.example/initial.zip',
    maxIterations: 50,
    pollMinutesForTimeoutMessage: 90,
    fetchStatus,
    sleep: async () => {},
    log,
  });

describe('status polling survives a dropped connection', () => {
  it('the 12-20 failure: ready → one fetch failed → finished now succeeds', async () => {
    const seq = [
      async () => ({ status: 'ready' }),
      async () => { throw dropped(); },
      async () => ({ status: 'running', total_rows: 10 }),
      async () => ({ status: 'finished', total_rows: 42, file_url: 'https://files.example/final.zip' }),
    ];
    let i = 0;
    const log = vi.fn();
    const r = await poll(() => seq[i++](), log);
    expect(r).toEqual({ fileUrl: 'https://files.example/final.zip', totalRows: 42 });
    expect(log.mock.calls.flat().join('\n')).toMatch(/status poll failed \(fetch failed \(cause: UND_ERR_SOCKET other side closed\)\)/);
  });

  it('a 5xx / 429 status is retried too', async () => {
    let i = 0;
    const r = await poll(async () => {
      i++;
      if (i === 1) throw new TransientHttpError(503, 'status');
      if (i === 2) throw new TransientHttpError(429, 'status');
      return { status: 'finished', total_rows: 1 };
    });
    expect(r.totalRows).toBe(1);
  });

  it(`${MAX_CONSECUTIVE_STATUS_FAILURES} failures in a row still fail, naming the cause`, async () => {
    const f = vi.fn(async () => { throw dropped(); });
    await expect(poll(f)).rejects.toThrow(new RegExp(`status failed \\(${MAX_CONSECUTIVE_STATUS_FAILURES} in a row\\).*UND_ERR_SOCKET`));
    expect(f).toHaveBeenCalledTimes(MAX_CONSECUTIVE_STATUS_FAILURES);
  });

  it('a non-transient status error (e.g. HTTP 404: the job is gone) fails at once', async () => {
    const f = vi.fn(async () => { throw new Error('bulk-download status failed: 404'); });
    await expect(poll(f)).rejects.toThrow(/404/);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a successful poll resets the failure count', async () => {
    let i = 0;
    const r = await poll(async () => {
      i++;
      if (i === 12) return { status: 'finished', total_rows: 7 };
      if (i % 2 === 1) throw dropped();
      return { status: 'running' };
    });
    expect(r.totalRows).toBe(7);
  });
});

describe('downloadWithRetry', () => {
  const ok = () => new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 });
  it('retries a dropped connection and a 5xx, then returns the bytes', async () => {
    const f = vi.fn().mockRejectedValueOnce(dropped()).mockResolvedValueOnce(new Response('', { status: 502 })).mockResolvedValueOnce(ok());
    const buf = await downloadWithRetry('https://files.example/x.zip', { fetchImpl: f as unknown as typeof fetch, sleep: async () => {} });
    expect([...buf]).toEqual([80, 75, 3, 4]);
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('a 4xx fails at once', async () => {
    const f = vi.fn().mockResolvedValue(new Response('', { status: 404 }));
    await expect(downloadWithRetry('u', { fetchImpl: f as unknown as typeof fetch, sleep: async () => {} })).rejects.toThrow(/after 1 attempt\(s\): download HTTP 404/);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('gives up after the attempt budget with the cause', async () => {
    const f = vi.fn().mockRejectedValue(dropped());
    await expect(downloadWithRetry('u', { fetchImpl: f as unknown as typeof fetch, sleep: async () => {}, attempts: 4 })).rejects.toThrow(/after 4 attempt\(s\): fetch failed \(cause: UND_ERR_SOCKET/);
    expect(f).toHaveBeenCalledTimes(4);
  });
});

describe('isTransientFetchError / describeFetchError', () => {
  it('classifies', () => {
    expect(isTransientFetchError(dropped())).toBe(true);
    expect(isTransientFetchError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isTransientFetchError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(true);
    expect(isTransientFetchError(new TransientHttpError(500, 'x'))).toBe(true);
    expect(isTransientFetchError(new Error('bulk-download status failed: 404'))).toBe(false);
    expect(isTransientFetchError(new SyntaxError('Unexpected token <'))).toBe(false);
  });
  it('adds the cause', () => {
    expect(describeFetchError(dropped())).toBe('fetch failed (cause: UND_ERR_SOCKET other side closed)');
    expect(describeFetchError(new Error('plain'))).toBe('plain');
  });
});

describe('wiring: the ingest script uses both', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('scripts/ingest-usaspending-awards.ts', 'utf8');
  it('downloads the zip with retries and marks 429/5xx status replies as transient', () => {
    expect(src).toMatch(/await downloadWithRetry\(pollResult\.fileUrl/);
    expect(src).not.toMatch(/await \(await fetch\(pollResult\.fileUrl\)\)\.arrayBuffer\(\)/);
    expect(src).toMatch(/resp\.status === 429 \|\| resp\.status >= 500\) throw new TransientHttpError/);
  });
});

describe('retries are charged against the acquisition TIME budget (Codex on #3543)', () => {
  it('five 503s then one running, forever, times out at the budget instead of sleeping ~7 hours', async () => {
    let i = 0;
    let slept = 0;
    const maxIterations = maxPollIterationsFor(90);
    await expect(pollBulkDownloadUntilReady({
      statusUrl: 's', initialFileUrl: 'f', maxIterations, pollMinutesForTimeoutMessage: 90,
      fetchStatus: async () => { i++; if (i % 6 === 0) return { status: 'running' }; throw new TransientHttpError(503, 'status'); },
      sleep: async (ms) => { slept += ms; },
    })).rejects.toThrow(/did not finish within ~90 min/);
    expect(slept).toBeLessThanOrEqual(90 * 60_000);
    expect(slept).toBeGreaterThan(89 * 60_000);
  });
  it('a normal 5 s cadence still gets its full poll count', async () => {
    let n = 0;
    await expect(pollBulkDownloadUntilReady({
      statusUrl: 's', initialFileUrl: 'f', maxIterations: 4, pollMinutesForTimeoutMessage: 1,
      fetchStatus: async () => { n++; return { status: 'running' }; }, sleep: async () => {},
    })).rejects.toThrow(/did not finish within ~1 min/);
    expect(n).toBe(5);
  });
});
