/**
 * Reviewer A on #2975: a budget cap that fails open must be noticed: each fail-open is counted, and an ops alert
 * fires at most once per day (shared dedupe store), with the store read throttled per instance.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn() }));
vi.mock('@/lib/ops-alert-dedup', () => ({ shouldSendAlert: vi.fn() }));
vi.mock('next/server', () => ({ after: () => { throw new Error('after() called outside a request scope'); } }));
import { noteBudgetFailOpen, budgetFailOpenCounts, resetBudgetFailOpenState, scheduleBudgetFailOpenAlert, CHECK_EVERY_MS, BUDGET_FAIL_OPEN_ALERT_KEY } from './budget-fail-open-alert';

const T0 = Date.UTC(2015, 5, 15, 12, 0, 0);
const db = () => ({}) as never;
beforeEach(() => resetBudgetFailOpenState());

describe('noteBudgetFailOpen', () => {
  it('sends one alert, deduped by UTC day, then throttles the store read for 10 minutes', async () => {
    const gate = vi.fn(async () => ({ send: true, reason: 'new' as const }));
    const send = vi.fn(async () => ({ ok: true }));
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 })).toBe('sent');
    expect(gate).toHaveBeenCalledWith(expect.anything(), BUDGET_FAIL_OPEN_ALERT_KEY, '2015-06-15');
    expect(send.mock.calls[0][0]).toMatchObject({ dedupe: { key: BUDGET_FAIL_OPEN_ALERT_KEY, fingerprint: '2015-06-15' } });
    for (let i = 1; i <= 5; i++) expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 + i * 1000 })).toBe('counted');
    expect(gate).toHaveBeenCalledTimes(1);
    expect(budgetFailOpenCounts()).toEqual({ total: 6, sinceAttempt: 5 });
  });

  it('after the throttle window the store decides: already alerted today is suppressed', async () => {
    const gate = vi.fn(async () => ({ send: false, reason: 'suppressed' as const }));
    const send = vi.fn();
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 })).toBe('suppressed');
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 + CHECK_EVERY_MS })).toBe('suppressed');
    expect(send).not.toHaveBeenCalled();
  });

  it('a post Slack refused is "failed": the count is kept for the next window, and the reason is logged', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gate = vi.fn(async () => ({ send: true, reason: 'new' as const }));
    const send = vi.fn(async () => ({ ok: false, error: 'SLACK_OPS_CHANNEL unset' }));
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 })).toBe('failed');
    expect(budgetFailOpenCounts().sinceAttempt).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('SLACK_OPS_CHANNEL unset'));
    err.mockRestore();
  });

  it('never throws (a store error is "failed")', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gate = vi.fn(async () => { throw new Error('store down'); });
    await expect(noteBudgetFailOpen({ db, gate, now: () => T0 })).resolves.toBe('failed');
    err.mockRestore();
  });
});

describe('backstop + after() (Reviewers A/B on #2976)', () => {
  it('a store outage (gate fails open as no-store) still posts at most once per instance per day', async () => {
    const gate = vi.fn(async () => ({ send: true, reason: 'no-store' as const }));
    const send = vi.fn(async () => ({ ok: true }));
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 })).toBe('sent');
    for (let i = 1; i <= 6; i++) expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 + i * CHECK_EVERY_MS })).toBe('suppressed');
    expect(send).toHaveBeenCalledTimes(1);
    expect(gate).toHaveBeenCalledTimes(1); // the backstop answers without the store
  });
  it('a new UTC day can post again', async () => {
    const gate = vi.fn(async () => ({ send: true, reason: 'no-store' as const }));
    const send = vi.fn(async () => ({ ok: true }));
    await noteBudgetFailOpen({ db, gate, send, now: () => T0 });
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 + 24 * 3600_000 })).toBe('sent');
  });
  it('a failed post does not set the backstop (the next window retries)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const gate = vi.fn(async () => ({ send: true, reason: 'no-store' as const }));
    const send = vi.fn().mockResolvedValueOnce({ ok: false, error: 'x' }).mockResolvedValueOnce({ ok: true });
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 })).toBe('failed');
    expect(await noteBudgetFailOpen({ db, gate, send, now: () => T0 + CHECK_EVERY_MS })).toBe('sent');
    err.mockRestore();
  });
  it('scheduleBudgetFailOpenAlert hands the work to after(); outside a request it runs detached and never throws', () => {
    const scheduled: Array<() => Promise<unknown>> = [];
    scheduleBudgetFailOpenAlert((fn) => { scheduled.push(fn); });
    expect(scheduled).toHaveLength(1);
    expect(() => scheduleBudgetFailOpenAlert()).not.toThrow(); // the mocked after() throws: detached fallback
  });
});

