/**
 * Codex on #3054: the content counter (a) is unknown, never 0, when KV cannot be read; (b) moves only on a successful
 * generation (a peek never spends it); (c) never reads above the cap.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, number>();
const kvState = vi.hoisted(() => ({ fail: false, incrFail: false }));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => { if (kvState.fail) throw new Error('kv down'); return store.get(k) ?? null; }),
    ttl: vi.fn(async () => 3600),
    incr: vi.fn(async (k: string) => { if (kvState.fail || kvState.incrFail) throw new Error('kv down'); await Promise.resolve(); const n = (store.get(k) ?? 0) + 1; store.set(k, n); return n; }),
    decr: vi.fn(async (k: string) => { const n = (store.get(k) ?? 0) - 1; store.set(k, n); return n; }),
    set: vi.fn(async (k: string, v: number) => { store.set(k, v); return 'OK'; }),
    expire: vi.fn(async () => 1),
  },
}));
vi.mock('@/lib/kv-ops-signal', () => ({ isKvQuotaError: () => false, signalKvFailure: () => {} }));

import { getContentUsage, getUsageCount, refundContentGeneration, reserveContentGeneration } from './rate-limit';
import { kv } from '@vercel/kv';

const ME = 'me@example.com';
beforeEach(() => { store.clear(); kvState.fail = false; kvState.incrFail = false; vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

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
