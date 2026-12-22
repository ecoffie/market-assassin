/**
 * Codex on #3054: the content counter (a) is unknown, never 0, when KV cannot be read; (b) moves only on a successful
 * generation (a peek never spends it); (c) never reads above the cap.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, number>();
const kvState = vi.hoisted(() => ({ fail: false, incrFail: false, ttlFail: false, pipelineFail: false, ttl: 3600, pipelineExecs: 0 }));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => { if (kvState.fail) throw new Error('kv down'); return store.get(k) ?? null; }),
    ttl: vi.fn(async () => { if (kvState.ttlFail) throw new Error('ttl down'); return kvState.ttl; }),
    incr: vi.fn(async (k: string) => { if (kvState.fail || kvState.incrFail) throw new Error('kv down'); await Promise.resolve(); const n = (store.get(k) ?? 0) + 1; store.set(k, n); return n; }),
    decr: vi.fn(async (k: string) => { const n = (store.get(k) ?? 0) - 1; store.set(k, n); return n; }),
    set: vi.fn(async (k: string, v: number) => { store.set(k, v); return 'OK'; }),
    expire: vi.fn(async () => 1),
    // #3119: get + ttl in one round trip. Like Upstash, the pipeline fails as a whole when any command fails.
    pipeline: vi.fn(() => {
      const ops: Array<() => Promise<unknown>> = [];
      const p = {
        get: (k: string) => { ops.push(async () => { if (kvState.fail) throw new Error('kv down'); return store.get(k) ?? null; }); return p; },
        ttl: () => { ops.push(async () => { if (kvState.ttlFail) throw new Error('ttl down'); return kvState.ttl; }); return p; },
        exec: async () => { kvState.pipelineExecs++; if (kvState.pipelineFail) throw new Error('pipeline down'); return Promise.all(ops.map((o) => o())); },
      };
      return p;
    }),
  },
}));
vi.mock('@/lib/kv-ops-signal', () => ({ isKvQuotaError: () => false, signalKvFailure: () => {} }));

import { getContentUsage, getUsageCount, rateLimitResponse, refundContentGeneration, reserveContentGeneration } from './rate-limit';
import { kv } from '@vercel/kv';

const ME = 'me@example.com';
beforeEach(() => { store.clear(); kvState.fail = false; kvState.incrFail = false; kvState.ttlFail = false; kvState.pipelineFail = false; kvState.pipelineExecs = 0; kvState.ttl = 3600; vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('content quota counter', () => {
  it('a failed KV read is UNKNOWN (null), never 0', async () => {
    kvState.fail = true;
    expect(await getContentUsage(ME)).toMatchObject({ used: null, remaining: null, limit: 10 });
    expect(await getUsageCount(`content:${ME}`)).toBeNull();
  });
  it('a reservation takes one slot atomically, with a 24h expiry on the first use', async () => {
    const r = await reserveContentGeneration(ME);
    expect(r).toMatchObject({ allowed: true, via: 'kv', remaining: 9 });
    expect(store.get(`rl:content:${ME}`)).toBe(1);
    expect(kv.expire).toHaveBeenCalledWith(`rl:content:${ME}`, 86400);
  });
  it('3 CONCURRENT requests with 1 slot left: exactly 1 succeeds, and the counter ends at the cap (never 11/10)', async () => {
    store.set(`rl:content:${ME}`, 9);
    const rs = await Promise.all([reserveContentGeneration(ME), reserveContentGeneration(ME), reserveContentGeneration(ME)]);
    expect(rs.filter((r) => r.allowed)).toHaveLength(1);
    expect(store.get(`rl:content:${ME}`)).toBe(10);
  });
  it('an INCR failure falls back to the per-instance limiter (never unlimited)', async () => {
    kvState.incrFail = true;
    const rs = [];
    for (let i = 0; i < 11; i++) rs.push(await reserveContentGeneration(`fallback-${ME}`));
    expect(rs.slice(0, 10).every((r) => r.allowed && r.via === 'local')).toBe(true);
    expect(rs[10]).toMatchObject({ allowed: false, via: null });
  });
  it('a refund gives the slot back (failed or empty generation), never below 0', async () => {
    const r = await reserveContentGeneration(ME);
    await refundContentGeneration(ME, r);
    expect(store.get(`rl:content:${ME}`)).toBe(0);
    await refundContentGeneration(ME, r);
    expect(store.get(`rl:content:${ME}`)).toBe(0);
    await refundContentGeneration(ME, { via: null }); // a refused request has nothing to refund
    expect(store.get(`rl:content:${ME}`)).toBe(0);
  });
  it('at the cap a reservation is refused, and the count shown never exceeds the cap', async () => {
    store.set(`rl:content:${ME}`, 10);
    expect((await reserveContentGeneration(ME)).allowed).toBe(false);
    expect(store.get(`rl:content:${ME}`)).toBe(10);
    store.set(`rl:content:${ME}`, 12); // a legacy over-count from the old increment-first limiter
    expect(await getContentUsage(ME)).toMatchObject({ used: 10, remaining: 0 });
  });
});

describe('#3082: the content reset date is real or unknown, never guessed', () => {
  it('a failed TTL read leaves the count known and the reset date UNKNOWN (null), not "24h from now"', async () => {
    store.set(`rl:content:${ME}`, 4);
    kvState.ttlFail = true;
    expect(await getContentUsage(ME)).toMatchObject({ used: 4, remaining: 6, resetAt: null });
  });
  it('no window running (nothing used yet) has no reset date', async () => {
    kvState.ttl = -2; // key missing
    expect(await getContentUsage(ME)).toMatchObject({ used: 0, remaining: 10, resetAt: null });
  });
  it('a running window reports when it ends', async () => {
    store.set(`rl:content:${ME}`, 2);
    const before = Math.floor(Date.now() / 1000);
    const { resetAt } = await getContentUsage(ME);
    expect(resetAt).toBeGreaterThanOrEqual(before + 3600);
    expect(resetAt).toBeLessThanOrEqual(before + 3601);
  });
  it('at the cap with an unreadable TTL, the 429 carries no guessed Retry-After / reset', async () => {
    store.set(`rl:content:${ME}`, 10);
    kvState.ttlFail = true;
    const r = await reserveContentGeneration(ME);
    expect(r).toMatchObject({ allowed: false, resetAt: 0 });
    const res = rateLimitResponse(r);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeNull();
    expect(res.headers.get('X-RateLimit-Reset')).toBeNull();
  });
  it('with a known window the 429 still says when to retry', async () => {
    store.set(`rl:content:${ME}`, 10);
    const res = rateLimitResponse(await reserveContentGeneration(ME));
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(3500);
  });
});

describe('#3119: the count and its reset time come from the same window', () => {
  it('one pipeline reads both: no separate get/ttl round trips when it works', async () => {
    store.set(`rl:content:${ME}`, 10);
    kvState.ttl = 120;
    const before = Math.floor(Date.now() / 1000);
    const u = await getContentUsage(ME);
    expect(kvState.pipelineExecs).toBe(1);
    expect(kv.get).not.toHaveBeenCalled();
    expect(kv.ttl).not.toHaveBeenCalled();
    expect(u).toMatchObject({ used: 10, remaining: 0 });
    expect(u.resetAt).toBeGreaterThanOrEqual(before + 120);
    expect(u.resetAt).toBeLessThanOrEqual(before + 121);
  });

  it('a failed pipeline falls back to two reads: count known, reset unknown if the TTL read fails', async () => {
    store.set(`rl:content:${ME}`, 4);
    kvState.pipelineFail = true;
    kvState.ttlFail = true;
    expect(await getContentUsage(ME)).toMatchObject({ used: 4, remaining: 6, resetAt: null });
    expect(kv.get).toHaveBeenCalledTimes(1);
  });

  it('everything down is unknown, never 0', async () => {
    kvState.pipelineFail = true;
    kvState.fail = true;
    expect(await getContentUsage(ME)).toMatchObject({ used: null, remaining: null, resetAt: null });
  });
});
