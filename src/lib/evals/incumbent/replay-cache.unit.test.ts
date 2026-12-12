import { describe, expect, it } from 'vitest';
import { cacheable, cacheDigest, cacheKey, makeReplayFetch, ReplayCacheMiss, REPLAY_CACHE_VERSION, type ReplayCache } from './replay-cache';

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
    expect(r.stats).toEqual({ hits: 0, live: 1, uncached: 1 });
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
});
