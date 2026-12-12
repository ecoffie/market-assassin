import { describe, expect, it } from 'vitest';
import { findFollowOnAnyWinner } from '@/lib/recompete/find-followon-any';
import { assertFrozenInputs, cacheable, cacheDigest, cacheKey, makeReplayFetch, ReplayCacheMiss, REPLAY_CACHE_VERSION, type ReplayCache } from './replay-cache';

const respond = (seq: Array<[number, string]>) => {
  let i = 0;
  const calls: string[] = [];
  const f = (async (url: string) => { calls.push(url); const [s, b] = seq[Math.min(i++, seq.length - 1)]; return new Response(b, { status: s }); }) as unknown as typeof fetch;
  return { f, calls };
};
const noSleep = async () => {};
const POST = { method: 'POST', body: '{"a":1}' };

describe('replay cache (Data Core harness rule 5)', () => {
  it('red check: a 404 is never cached, so the next run asks again', async () => {
    const cache: ReplayCache = {};
    const { f, calls } = respond([[404, 'not found'], [200, '{"ok":true}']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect((await r.fetch('https://x/a')).status).toBe(404);
    expect(Object.keys(cache)).toHaveLength(0);
    expect(r.stats).toEqual({ hits: 0, live: 1, uncached: 1, misses: 0 });
    expect((await r.fetch('https://x/a')).status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(Object.keys(cache)).toHaveLength(1);
  });
  it('an empty 200 body is not cached', () => {
    expect(cacheable(200, '')).toBe(false);
    expect(cacheable(200, '   ')).toBe(false);
    expect(cacheable(200, '{"results":[]}')).toBe(true);
    expect(cacheable(500, '{}')).toBe(false);
  });
  it('a cached 2xx answer is replayed without a call', async () => {
    const cache: ReplayCache = {};
    const { f, calls } = respond([[200, '{"n":1}']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep });
    await r.fetch('https://x/b', POST);
    const again = await r.fetch('https://x/b', POST);
    expect(await again.text()).toBe('{"n":1}');
    expect(calls).toHaveLength(1);
    expect(r.stats.hits).toBe(1);
  });
  it('red check: --replay-only throws on a miss instead of going live', async () => {
    const { f, calls } = respond([[200, '{}']]);
    const r = makeReplayFetch({ cache: {}, replayOnly: true, fetchImpl: f, sleep: noSleep });
    await expect(r.fetch('https://x/c')).rejects.toBeInstanceOf(ReplayCacheMiss);
    expect(calls).toHaveLength(0);
  });
  it('red check: a cache filled under another version is not reused', async () => {
    const cache: ReplayCache = { [cacheKey('https://x/d', undefined, 'old-version')]: { status: 200, body: '{"stale":true}' } };
    const { f, calls } = respond([[200, '{"fresh":true}']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect(await (await r.fetch('https://x/d')).text()).toBe('{"fresh":true}');
    expect(calls).toHaveLength(1);
  });
  it('keys depend on version, method, url and body', () => {
    const base = cacheKey('https://x/e', POST);
    expect(cacheKey('https://x/e', POST)).toBe(base);
    expect(cacheKey('https://x/e', { ...POST, body: '{"a":2}' })).not.toBe(base);
    expect(cacheKey('https://x/e', { method: 'GET' })).not.toBe(base);
    expect(cacheKey('https://x/e', POST, `${REPLAY_CACHE_VERSION}-next`)).not.toBe(base);
  });
  it('retries 503 and 429, then caches the 200', async () => {
    const cache: ReplayCache = {};
    const { f, calls } = respond([[503, ''], [429, ''], [200, '{"ok":1}']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect((await r.fetch('https://x/f')).status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(Object.keys(cache)).toHaveLength(1);
  });
  it('a persistent 503 is returned after the last attempt, uncached', async () => {
    const cache: ReplayCache = {};
    const { f, calls } = respond([[503, 'down']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep, maxAttempts: 3 });
    expect((await r.fetch('https://x/g')).status).toBe(503);
    expect(calls).toHaveLength(3);
    expect(Object.keys(cache)).toHaveLength(0);
  });
  it('digest is order-independent and changes with content', () => {
    const a: ReplayCache = { k1: { status: 200, body: 'x' }, k2: { status: 200, body: 'y' } };
    const b: ReplayCache = { k2: { status: 200, body: 'y' }, k1: { status: 200, body: 'x' } };
    expect(cacheDigest(a)).toBe(cacheDigest(b));
    expect(cacheDigest({ ...a, k2: { status: 200, body: 'z' } })).not.toBe(cacheDigest(a));
  });
  it('red check: a cached 404 or empty body is never replayed; --replay-only throws a miss', async () => {
    const cache: ReplayCache = {
      [cacheKey('https://x/h')]: { status: 404, body: 'not found' },
      [cacheKey('https://x/i')]: { status: 200, body: '' },
      [cacheKey('https://x/j')]: { status: 200 } as unknown as { status: number; body: string },
    };
    const { f, calls } = respond([[200, '{}']]);
    const r = makeReplayFetch({ cache, replayOnly: true, fetchImpl: f, sleep: noSleep });
    for (const u of ['https://x/h', 'https://x/i', 'https://x/j']) await expect(r.fetch(u)).rejects.toBeInstanceOf(ReplayCacheMiss);
    expect(calls).toHaveLength(0);
    expect(r.stats.hits).toBe(0);
  });
  it('a poisoned cache entry is refetched live and overwritten when not replay-only', async () => {
    const cache: ReplayCache = { [cacheKey('https://x/k')]: { status: 404, body: 'not found' } };
    const { f, calls } = respond([[200, '{"fresh":1}']]);
    const r = makeReplayFetch({ cache, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect(await (await r.fetch('https://x/k')).text()).toBe('{"fresh":1}');
    expect(calls).toHaveLength(1);
    expect(cache[cacheKey('https://x/k')]).toEqual({ status: 200, body: '{"fresh":1}' });
  });
  it('each retry attempt gets its own fresh, non-aborted timeout signal', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let n = 0;
    const f = (async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      if (++n === 1) throw new Error('boom');
      return new Response('{"ok":1}', { status: 200 });
    }) as unknown as typeof fetch;
    const r = makeReplayFetch({ cache: {}, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect((await r.fetch('https://x/l')).status).toBe(200);
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeDefined();
    expect(signals[1]).toBeDefined();
    expect(signals[0]).not.toBe(signals[1]);
    expect(signals[0]!.aborted).toBe(false);
    expect(signals[1]!.aborted).toBe(false);
  });
  it('a caller signal is combined with the per-attempt timeout', async () => {
    const ctl = new AbortController();
    const seen: AbortSignal[] = [];
    const f = (async (_u: string, init?: RequestInit) => { seen.push(init!.signal!); return new Response('{"ok":1}', { status: 200 }); }) as unknown as typeof fetch;
    const r = makeReplayFetch({ cache: {}, replayOnly: false, fetchImpl: f, sleep: noSleep });
    await r.fetch('https://x/m', { signal: ctl.signal });
    expect(seen[0]).not.toBe(ctl.signal);
    ctl.abort();
    expect(seen[0].aborted).toBe(true);
  });
  it('attemptTimeoutMs aborts an attempt that hangs', async () => {
    const f = ((_u: string, init?: RequestInit) => new Promise((_ok, no) => init!.signal!.addEventListener('abort', () => no(init!.signal!.reason)))) as unknown as typeof fetch;
    const r = makeReplayFetch({ cache: {}, replayOnly: false, fetchImpl: f, sleep: noSleep, maxAttempts: 2, attemptTimeoutMs: 10 });
    await expect(r.fetch('https://x/n')).rejects.toBeDefined();
  });
  it('stats.live counts every network attempt, retries and thrown attempts included', async () => {
    let n = 0;
    const f = (async () => {
      n++;
      if (n === 1) throw new Error('reset');
      if (n === 2) return new Response('', { status: 503 });
      if (n === 3) return new Response('', { status: 429 });
      return new Response('{"ok":1}', { status: 200 });
    }) as unknown as typeof fetch;
    const r = makeReplayFetch({ cache: {}, replayOnly: false, fetchImpl: f, sleep: noSleep });
    expect((await r.fetch('https://x/o')).status).toBe(200);
    expect(n).toBe(4);
    expect(r.stats.live).toBe(4);
    await r.fetch('https://x/o');
    expect(r.stats.live).toBe(4);
    expect(r.stats.hits).toBe(1);
  });
  it('stats.live counts the attempts of a request that finally throws', async () => {
    const f = (async () => { throw new Error('down'); }) as unknown as typeof fetch;
    const r = makeReplayFetch({ cache: {}, replayOnly: false, fetchImpl: f, sleep: noSleep, maxAttempts: 3 });
    await expect(r.fetch('https://x/p')).rejects.toThrow('down');
    expect(r.stats.live).toBe(3);
  });
  it('red check: a --replay-only miss swallowed by the caller still fails the run', async () => {
    const cache: ReplayCache = { [cacheKey('https://x/q')]: { status: 200, body: '{"ok":1}' } };
    const r = makeReplayFetch({ cache, replayOnly: true, fetchImpl: respond([[200, '{}']]).f, sleep: noSleep });
    expect(() => assertFrozenInputs(r.stats, r.missed)).not.toThrow();
    await r.fetch('https://x/q');
    // The follow-on finder does exactly this with a thrown miss.
    const swallowed = await r.fetch('https://x/missing', POST).catch(() => 'swallowed');
    expect(swallowed).toBe('swallowed');
    expect(r.stats.misses).toBe(1);
    expect(() => assertFrozenInputs(r.stats, r.missed)).toThrow(ReplayCacheMiss);
    expect(() => assertFrozenInputs(r.stats, r.missed)).toThrow(/POST https:\/\/x\/missing/);
  });
  it('red check: findFollowOnAnyWinner swallows a --replay-only miss into a failed row; the stats still flag it', async () => {
    const r = makeReplayFetch({ cache: {}, replayOnly: true, fetchImpl: respond([[200, '{}']]).f, sleep: noSleep });
    const res = await findFollowOnAnyWinner(
      { piid: 'P1', incumbent_name: 'ACME', incumbent_uei: 'UEI1', period_of_performance_current_end: '2025-01-01', naics_code: '541512', awarding_sub_agency: 'Dept of X' } as never,
      { fetchImpl: r.fetch },
    );
    expect(res.status).toBe('failed');
    expect(() => assertFrozenInputs(r.stats, r.missed)).toThrow(ReplayCacheMiss);
  });
});
