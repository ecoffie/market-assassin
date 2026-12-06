/**
 * Codex on #3054: the content counter (a) is unknown, never 0, when KV cannot be read; (b) moves only on a successful
 * generation (a peek never spends it); (c) never reads above the cap.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, number>();
const kvState = vi.hoisted(() => ({ fail: false }));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => { if (kvState.fail) throw new Error('kv down'); return store.get(k) ?? null; }),
    ttl: vi.fn(async () => 3600),
    incr: vi.fn(async (k: string) => { if (kvState.fail) throw new Error('kv down'); const n = (store.get(k) ?? 0) + 1; store.set(k, n); return n; }),
    expire: vi.fn(async () => 1),
  },
}));
vi.mock('@/lib/kv-ops-signal', () => ({ isKvQuotaError: () => false, signalKvFailure: () => {} }));

import { getContentUsage, getUsageCount, peekContentQuota, recordContentGeneration } from './rate-limit';
import { kv } from '@vercel/kv';

const ME = 'me@example.com';
beforeEach(() => { store.clear(); kvState.fail = false; vi.clearAllMocks(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('content quota counter', () => {
  it('a failed KV read is UNKNOWN (null), never 0', async () => {
    kvState.fail = true;
    expect(await getContentUsage(ME)).toMatchObject({ used: null, remaining: null, limit: 10 });
    expect(await getUsageCount(`content:${ME}`)).toBeNull();
  });
  it('a peek never spends the quota; a recorded success does, once, with a 24h expiry on the first use', async () => {
    await peekContentQuota(ME); await peekContentQuota(ME);
    expect(kv.incr).not.toHaveBeenCalled();
    await recordContentGeneration(ME);
    expect(store.get(`rl:content:${ME}`)).toBe(1);
    expect(kv.expire).toHaveBeenCalledWith(`rl:content:${ME}`, 86400);
  });
  it('at the cap the peek refuses, and the count shown never exceeds the cap', async () => {
    store.set(`rl:content:${ME}`, 10);
    expect((await peekContentQuota(ME)).allowed).toBe(false);
    store.set(`rl:content:${ME}`, 12); // a legacy over-count from the old increment-first limiter
    expect(await getContentUsage(ME)).toMatchObject({ used: 10, remaining: 0 });
  });
});
