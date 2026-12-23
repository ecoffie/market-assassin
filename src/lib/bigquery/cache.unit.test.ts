/** A cached "no such company" must be replaceable: getRollupBySlug(slug, true, true) re-reads past it (2026-12-23). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ store: new Map<string, unknown>(), query: vi.fn() }));
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => m.store.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { m.store.set(k, v); return 'OK'; }),
  },
}));
vi.mock('./client', async (orig) => ({ ...(await orig<typeof import('./client')>()), bqQuery: m.query }));

import { DATA_VERSION, bqResultState } from './cache';
import { getRollupBySlug, seoCacheKeys } from './recipients';

const KEY = `bq:${DATA_VERSION}:${seoCacheKeys.rollupBySlug('parent-co')}`;
const PARENT = { rollup_uei: 'PARENT000001', canonical_slug: 'parent-co' };

beforeEach(() => { m.store.clear(); m.query.mockReset(); m.store.set(KEY, []); });

describe('getRollupBySlug over a cached empty answer', () => {
  it('a plain live read keeps trusting the cached empty', async () => {
    expect(await getRollupBySlug('parent-co', true)).toBeNull();
    expect(m.query).not.toHaveBeenCalled();
  });
  it('a refresh re-reads it and stores the answer for the next cache-only read', async () => {
    m.query.mockResolvedValue([PARENT]);
    expect(await getRollupBySlug('parent-co', true, true)).toEqual(PARENT);
    expect(await getRollupBySlug('parent-co')).toEqual(PARENT);
    expect(m.query).toHaveBeenCalledTimes(1);
  });
  it('a failed refresh answers null and does not overwrite the cache', async () => {
    m.query.mockRejectedValue(new Error('Custom quota exceeded'));
    expect(await getRollupBySlug('parent-co', true, true)).toBeNull();
    expect(m.store.get(KEY)).toEqual([]);
    // "could not check", never "confirmed: no such company" — until a later read is answered.
    expect(bqResultState(seoCacheKeys.rollupBySlug('parent-co'), 0)).toBe('failed');
    await getRollupBySlug('parent-co');
    expect(bqResultState(seoCacheKeys.rollupBySlug('parent-co'), 0)).toBe('empty');
  });
});
