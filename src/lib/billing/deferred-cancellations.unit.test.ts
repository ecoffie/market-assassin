import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFERRED_CAPABILITY, deferredKvKey, listOpenDeferredCancellations, recordDeferredCancellation, resolveDeferredCancellation,
  type DeferredStoreKv,
} from './deferred-cancellations';

const rec = { mode: 'live' as const, eventId: 'evt_1', subscriptionId: 'sub_1', kind: 'Mindy app', eventCreated: 1_700_000_000, email: 'a@example.com' };

function fakeKv(opts: { down?: boolean } = {}) {
  const store = new Map<string, unknown>();
  const kv: DeferredStoreKv = {
    set: vi.fn(async (k: string, v: unknown, o?: { nx?: boolean }) => {
      if (opts.down) throw new Error('kv down');
      if (o?.nx && store.has(k)) return null;
      store.set(k, v); return 'OK';
    }),
    del: vi.fn(async (k: string) => { if (opts.down) throw new Error('kv down'); return store.delete(k) ? 1 : 0; }),
    get: vi.fn(async (k: string) => { if (opts.down) throw new Error('kv down'); return store.get(k) ?? null; }),
    scan: vi.fn(async (_c: number | string, o: { match: string }) => {
      if (opts.down) throw new Error('kv down');
      const prefix = o.match.replace('*', '');
      return ['0', [...store.keys()].filter((k) => k.startsWith(prefix))] as [string, string[]];
    }),
  };
  return { kv, store };
}

/** Minimal access_grants table: eq/in filters over rows, metadata->>event_id supported. */
function fakeSb(opts: { failInsert?: boolean; failSelect?: boolean } = {}) {
  const rows: Array<Record<string, unknown>> = [];
  const sb = {
    from: () => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const q: Record<string, unknown> = {};
      let window: [number, number] | null = null;
      const get = (r: Record<string, unknown>, col: string) => (col.startsWith('metadata->>') ? (r.metadata as Record<string, unknown> | null)?.[col.slice(11)] : r[col]);
      Object.assign(q, {
        select: () => q,
        eq: (col: string, v: unknown) => { filters.push((r) => get(r, col) === v); return q; },
        in: (col: string, vs: unknown[]) => { filters.push((r) => vs.includes(get(r, col))); return q; },
        order: () => q,
        limit: () => q,
        range: (from: number, to: number) => { window = [from, to]; return q; },
        then: (res: (v: unknown) => unknown) => {
          const matched = rows.filter((r) => filters.every((f) => f(r)));
          return res(opts.failSelect ? { data: null, error: { message: 'db down' } } : { data: window ? matched.slice(window[0], window[1] + 1) : matched, error: null });
        },
        insert: async (row: Record<string, unknown>) => {
          if (opts.failInsert) return { error: { message: 'db down' } };
          rows.push(row); return { error: null };
        },
      });
      return q;
    },
  } as unknown as SupabaseClient;
  return { sb, rows };
}

describe('deferred cancellation records', () => {
  it('writes one KV record per event (nx) holding Stripe ids only, no email', async () => {
    const { kv, store } = fakeKv();
    expect(await recordDeferredCancellation(rec, { kv, sb: null })).toEqual({ durable: true, store: 'kv' });
    await recordDeferredCancellation({ ...rec, eventCreated: 1 }, { kv, sb: null });
    expect(store.size).toBe(1);
    expect(store.get(deferredKvKey('live', 'evt_1'))).toEqual({ mode: 'live', eventId: 'evt_1', subscriptionId: 'sub_1', kind: 'Mindy app', eventCreated: 1_700_000_000 });
  });

  it('falls back to a Supabase row when KV is down, once per event', async () => {
    const { kv } = fakeKv({ down: true });
    const { sb, rows } = fakeSb();
    expect(await recordDeferredCancellation(rec, { kv, sb })).toEqual({ durable: true, store: 'supabase' });
    expect(await recordDeferredCancellation(rec, { kv, sb })).toEqual({ durable: true, store: 'supabase' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ capability: DEFERRED_CAPABILITY, action: 'deferred', email: 'a@example.com' });
  });

  it('reports durable:false (never throws) when both stores fail', async () => {
    const out = await recordDeferredCancellation(rec, { kv: fakeKv({ down: true }).kv, sb: fakeSb({ failInsert: true }).sb });
    expect(out).toMatchObject({ durable: false });
    expect((out as { errors: string[] }).errors.join(' ')).toMatch(/kv: kv down.*supabase: db down/);
    expect(await recordDeferredCancellation(rec, { kv: fakeKv({ down: true }).kv, sb: null })).toMatchObject({ durable: false });
  });

  it('enumerates the open backlog across both stores, oldest first, deduplicated', async () => {
    const { kv } = fakeKv();
    const { sb } = fakeSb();
    await recordDeferredCancellation({ ...rec, eventId: 'evt_b', eventCreated: 200 }, { kv, sb });
    await recordDeferredCancellation({ ...rec, eventId: 'evt_t', mode: 'test', eventCreated: 300 }, { kv, sb });
    await recordDeferredCancellation({ ...rec, eventId: 'evt_a', eventCreated: 100 }, { kv: fakeKv({ down: true }).kv, sb });
    const out = await listOpenDeferredCancellations({ kv, sb });
    expect(out.ok).toBe(true);
    expect(out.open.map((o) => [o.eventId, o.mode, o.store])).toEqual([['evt_a', 'live', 'supabase'], ['evt_b', 'live', 'kv'], ['evt_t', 'test', 'kv']]);
  });

  it('resolving removes the record from whichever store holds it, and a resolved fallback row stops listing', async () => {
    const { kv } = fakeKv();
    const { sb, rows } = fakeSb();
    await recordDeferredCancellation({ ...rec, eventId: 'evt_k' }, { kv, sb });
    await recordDeferredCancellation({ ...rec, eventId: 'evt_s' }, { kv: fakeKv({ down: true }).kv, sb });
    await resolveDeferredCancellation('live', 'evt_k', { kv, sb });
    await resolveDeferredCancellation('live', 'evt_s', { kv, sb });
    await resolveDeferredCancellation('live', 'evt_s', { kv, sb }); // idempotent
    expect(rows.filter((r) => r.action === 'deferred_resolved')).toHaveLength(1);
    expect(await listOpenDeferredCancellations({ kv, sb })).toEqual({ ok: true, open: [] });
  });

  it('an unreadable store is UNKNOWN, never "nothing open": ok:false while still returning what the other store held', async () => {
    const { sb } = fakeSb();
    await recordDeferredCancellation(rec, { kv: fakeKv({ down: true }).kv, sb });
    const out = await listOpenDeferredCancellations({ kv: fakeKv({ down: true }).kv, sb });
    expect(out.ok).toBe(false);
    expect(out.open.map((o) => o.eventId)).toEqual(['evt_1']);
    expect(await listOpenDeferredCancellations({ kv: fakeKv().kv, sb: null })).toMatchObject({ ok: false });
  });

  it('lists every fallback row past the 1,000-row PostgREST page, never truncating', async () => {
    const { sb, rows } = fakeSb();
    for (let i = 0; i < 2_500; i++) {
      rows.push({ capability: DEFERRED_CAPABILITY, action: 'deferred', email: 'a@example.com', metadata: { event_id: `evt_${i}`, mode: 'live', subscription_id: 'sub', kind: 'Mindy app', event_created: i } });
    }
    const out = await listOpenDeferredCancellations({ kv: fakeKv().kv, sb });
    expect(out.ok).toBe(true);
    expect(out.open).toHaveLength(2_500);
  });

  it('an exact multiple of the page size ends on an empty page, and a runaway table is UNKNOWN, not truncated', async () => {
    const { sb, rows } = fakeSb();
    for (let i = 0; i < 1_000; i++) rows.push({ capability: DEFERRED_CAPABILITY, action: 'deferred', email: 'a@example.com', metadata: { event_id: `evt_${i}`, mode: 'live', event_created: i } });
    expect((await listOpenDeferredCancellations({ kv: fakeKv().kv, sb })).open).toHaveLength(1_000);
    for (let i = 1_000; i < 50_001; i++) rows.push({ capability: DEFERRED_CAPABILITY, action: 'deferred', email: 'a@example.com', metadata: { event_id: `evt_${i}`, mode: 'live', event_created: i } });
    const out = await listOpenDeferredCancellations({ kv: fakeKv().kv, sb });
    expect(out.ok).toBe(false);
    expect((out as { error: string }).error).toMatch(/incomplete/);
  });

  it('a resolved LIVE record never hides a TEST record with the same event id, and resolve touches only its own mode', async () => {
    const { kv } = fakeKv();
    const { sb, rows } = fakeSb();
    const down = fakeKv({ down: true }).kv;
    await recordDeferredCancellation({ ...rec, eventId: 'evt_same', mode: 'live' }, { kv: down, sb });
    await recordDeferredCancellation({ ...rec, eventId: 'evt_same', mode: 'test' }, { kv: down, sb });
    expect(rows).toHaveLength(2);
    await resolveDeferredCancellation('live', 'evt_same', { kv, sb });
    expect(rows.filter((r) => r.action === 'deferred_resolved').map((r) => (r.metadata as { mode: string }).mode)).toEqual(['live']);
    const out = await listOpenDeferredCancellations({ kv, sb });
    expect(out.open.map((o) => [o.eventId, o.mode])).toEqual([['evt_same', 'test']]);
  });

  it('a failed resolve leaves the record open (no throw)', async () => {
    const { kv } = fakeKv({ down: true });
    await expect(resolveDeferredCancellation('live', 'evt_1', { kv, sb: fakeSb({ failSelect: true }).sb })).resolves.toBeUndefined();
  });
});
