import { describe, expect, it, vi } from 'vitest';
import type { DeferredListResult, DeferredMode, OpenDeferredCancellation } from './deferred-cancellations';
import { AT_RISK_AFTER_HOURS, STRIPE_RETRY_WINDOW_HOURS, describeBacklog, reconcileDeferredCancellations } from './deferred-cancellation-reconcile';
import { deferredKvKey } from './deferred-cancellations';
import { runDeferredCancellationReconcile, DEFERRED_BACKLOG_ALERT_KEY } from './deferred-cancellation-reconcile-run';

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const hoursAgo = (h: number) => Math.floor(NOW / 1000 - h * 3600);
const rec = (eventId: string, ageH: number, over: Partial<OpenDeferredCancellation> = {}): OpenDeferredCancellation => ({
  mode: 'live', eventId, subscriptionId: `sub_${eventId}`, kind: 'Mindy app', eventCreated: hoursAgo(ageH), store: 'kv', ...over,
});

function deps(open: OpenDeferredCancellation[], statuses: Record<string, string | null | Error> = {}, list?: Partial<DeferredListResult>) {
  const resolve = vi.fn(async () => {});
  return {
    resolve,
    d: {
      list: async () => ({ ok: true, open, ...list }) as DeferredListResult,
      retrieveSubscriptionStatus: async (_m: DeferredMode, id: string) => {
        const v = id in statuses ? statuses[id] : 'canceled';
        if (v instanceof Error) throw v;
        return v;
      },
      resolve,
      nowMs: NOW,
    },
  };
}

describe('reconcileDeferredCancellations: every open cancellation is enumerated and its outcome confirmed', () => {
  it('classifies by age while the subscription is still ended', async () => {
    const { d } = deps([rec('young', 2), rec('risk', AT_RISK_AFTER_HOURS + 1), rec('old', STRIPE_RETRY_WINDOW_HOURS + 1)]);
    const r = await reconcileDeferredCancellations(d);
    expect(r.deferrals.map((x) => [x.eventId, x.outcome])).toEqual([['young', 'pending'], ['risk', 'at_risk'], ['old', 'expired']]);
    expect(r.counts).toMatchObject({ pending: 1, at_risk: 1, expired: 1 });
    expect(r.ok).toBe(false);
    expect(r.open).toBe(3);
  });

  it('only pending records is a healthy run', async () => {
    const r = await reconcileDeferredCancellations(deps([rec('young', 2)]).d);
    expect(r).toMatchObject({ ok: true, listComplete: true, open: 1 });
  });

  it('an empty backlog from readable stores is ok', async () => {
    expect(await reconcileDeferredCancellations(deps([]).d)).toMatchObject({ ok: true, open: 0 });
  });

  it('a subscription that is no longer ended is moot: the record is cleared, not alerted', async () => {
    const { d, resolve } = deps([rec('back', 50)], { sub_back: 'active' });
    const r = await reconcileDeferredCancellations(d);
    expect(r.deferrals[0]).toMatchObject({ outcome: 'moot', detail: 'subscription is active' });
    expect(resolve).toHaveBeenCalledWith('live', 'back');
    expect(r).toMatchObject({ ok: true, open: 0 });
  });

  it('a Stripe read failure or missing subscription is UNKNOWN (never resolved)', async () => {
    const { d, resolve } = deps([rec('a', 50), rec('b', 50)], { sub_a: new Error('stripe 500'), sub_b: null });
    const r = await reconcileDeferredCancellations(d);
    expect(r.deferrals.map((x) => x.outcome)).toEqual(['unknown', 'unknown']);
    expect(r.ok).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('an unreadable store makes the run not-ok even when nothing else is open, and keeps what was readable', async () => {
    const { d } = deps([rec('young', 2)], {}, { ok: false, error: 'kv: kv down' } as Partial<DeferredListResult>);
    const r = await reconcileDeferredCancellations(d);
    expect(r).toMatchObject({ ok: false, listComplete: false, listError: 'kv: kv down' });
    expect(r.deferrals).toHaveLength(1);
    expect(describeBacklog(r)[0]).toMatch(/could not be fully read: kv: kv down/);
  });

  it('a record with no event timestamp is expired, not pending (unknown age is never fresh)', async () => {
    const r = await reconcileDeferredCancellations(deps([rec('noage', 0, { eventCreated: 0 })]).d);
    expect(r.deferrals[0]).toMatchObject({ outcome: 'expired', ageHours: -1 });
  });

  it('describeBacklog lists IDs only (no email)', async () => {
    const r = await reconcileDeferredCancellations(deps([rec('risk', 30)]).d);
    expect(describeBacklog(r)).toEqual(['live risk (sub_risk, Mindy app, 30h, at_risk)']);
  });
});

// Reviewer B (Gemini) on #3098: sync-stripe-cache is a LIVE job, but test-mode deferrals in the shared stores could fail it
// (500 plus a daily ops page) forever: unset STRIPE_TEST_SECRET_KEY made them 'unknown', an aged one became 'at_risk'.
describe('reconcileDeferredCancellations: only live-mode records gate the live job', () => {
  const testRec = (id: string, ageH: number) => rec(id, ageH, { mode: 'test' });

  it('an aged test-mode record is out of scope: ok, not read from Stripe, not cleared', async () => {
    const { d, resolve } = deps([testRec('evt_test_old', STRIPE_RETRY_WINDOW_HOURS + 100)]);
    const read = vi.fn(d.retrieveSubscriptionStatus);
    const r = await reconcileDeferredCancellations({ ...d, retrieveSubscriptionStatus: read });
    expect(r).toMatchObject({ ok: true, open: 0, outOfScope: 1, counts: { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 }, deferrals: [] });
    expect(read).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('a test-mode record whose Stripe key is missing cannot turn the run red', async () => {
    const { d } = deps([testRec('evt_test_nokey', 30)], {});
    const r = await reconcileDeferredCancellations({
      ...d,
      retrieveSubscriptionStatus: async (mode) => { if (mode === 'test') throw new Error('no Stripe test key configured'); return 'canceled'; },
    });
    expect(r.ok).toBe(true);
    expect(describeBacklog(r)).toEqual([]);
  });

  it('a live at-risk record still fails the run, and the backlog never lists the test record', async () => {
    const { d } = deps([testRec('evt_test_x', 200), rec('evt_live_x', AT_RISK_AFTER_HOURS + 1)]);
    const r = await reconcileDeferredCancellations(d);
    expect(r).toMatchObject({ ok: false, open: 1, outOfScope: 1, counts: { at_risk: 1 } });
    expect(describeBacklog(r).join('\n')).toContain('evt_live_x');
    expect(describeBacklog(r).join('\n')).not.toContain('evt_test_x');
  });

  it('an unreadable store still fails the run (it may be hiding a live record)', async () => {
    const { d } = deps([testRec('evt_test_y', 2)], {}, { ok: false, error: 'kv: kv down' } as Partial<DeferredListResult>);
    expect((await reconcileDeferredCancellations(d)).ok).toBe(false);
  });

  it('modes can be widened explicitly to include test records', async () => {
    const { d } = deps([testRec('evt_test_z', AT_RISK_AFTER_HOURS + 1)]);
    const r = await reconcileDeferredCancellations({ ...d, modes: ['live', 'test'] });
    expect(r).toMatchObject({ ok: false, outOfScope: 0, counts: { at_risk: 1 } });
  });
});

describe('runDeferredCancellationReconcile: pages ops while a cancellation is at risk', () => {
  const emptySb = (() => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'limit', 'order', 'range']) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
    return { from: () => q } as never;
  })();
  const kvStub = { set: vi.fn(), del: vi.fn(), get: vi.fn(), scan: vi.fn() };
  const baseOverrides = (alerts: Array<Record<string, unknown>>) => ({
    kv: { ...kvStub, scan: vi.fn(async () => ['0', ['stripe:deferred-cancellation:live:evt_risk']] as [string, string[]]), get: vi.fn(async () => ({ eventId: 'evt_risk', subscriptionId: 'sub_risk', kind: 'Mindy app', eventCreated: hoursAgo(30) })) },
    sb: emptySb,
    shouldSendAlert: (async () => ({ send: true, reason: 'new' })) as never,
    retrieveSubscriptionStatus: async () => 'canceled' as string | null,
    sendOpsAlert: vi.fn(async (a: Record<string, unknown>) => { alerts.push(a); return { ok: true }; }) as never,
    nowMs: NOW,
  });

  it('sends one alert naming the event and returns the not-ok report', async () => {
    const alerts: Array<Record<string, unknown>> = [];
    const r = await runDeferredCancellationReconcile(baseOverrides(alerts));
    expect(r.ok).toBe(false);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].alertKey).toBe(DEFERRED_BACKLOG_ALERT_KEY);
    expect(String(alerts[0].html)).toContain('evt_risk');
  });

  it('a test-mode record with no STRIPE_TEST_SECRET_KEY configured neither fails the live run nor pages ops', async () => {
    const saved = { test: process.env.STRIPE_TEST_SECRET_KEY, live: process.env.STRIPE_SECRET_KEY };
    delete process.env.STRIPE_TEST_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    try {
      const alerts: Array<Record<string, unknown>> = [];
      const { retrieveSubscriptionStatus: _unused, ...o } = baseOverrides(alerts);
      void _unused;
      o.kv.scan = vi.fn(async () => ['0', [deferredKvKey('test', 'evt_test_old')]] as [string, string[]]);
      o.kv.get = vi.fn(async () => ({ eventId: 'evt_test_old', subscriptionId: 'sub_test', kind: 'Mindy app', eventCreated: hoursAgo(500) }));
      const r = await runDeferredCancellationReconcile(o);
      expect(r).toMatchObject({ ok: true, open: 0, outOfScope: 1 });
      expect(alerts).toHaveLength(0);
    } finally {
      if (saved.test !== undefined) process.env.STRIPE_TEST_SECRET_KEY = saved.test;
      if (saved.live !== undefined) process.env.STRIPE_SECRET_KEY = saved.live;
    }
  });

  it('a healthy backlog sends nothing', async () => {
    const alerts: Array<Record<string, unknown>> = [];
    const o = baseOverrides(alerts);
    o.kv.get = vi.fn(async () => ({ eventId: 'evt_new', subscriptionId: 'sub_new', kind: 'Mindy app', eventCreated: hoursAgo(1) }));
    expect((await runDeferredCancellationReconcile(o)).ok).toBe(true);
    expect(alerts).toHaveLength(0);
  });

  it('never throws: an exploding store is a failed report', async () => {
    const o = baseOverrides([]);
    o.kv.scan = vi.fn(async () => { throw new Error('kv down'); });
    const r = await runDeferredCancellationReconcile(o);
    expect(r).toMatchObject({ ok: false, listComplete: false });
  });
});
