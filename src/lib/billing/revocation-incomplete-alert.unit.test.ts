import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { alertRevocationIncomplete, isPersistentFailure, PERSISTENT_AFTER_SECONDS } from './revocation-incomplete-alert';

const NOW = Date.parse('2030-06-15T15:00:00Z');
const sb = {} as SupabaseClient;
const base = {
  sb, capability: 'alert_pro' as const, subscriptionId: 'sub_1', email: 'a@example.com', eventId: 'evt_1',
  eventCreated: NOW / 1000 - 2 * 3600, kvFailed: false, profileFailed: true, nowMs: NOW,
};
function deps(gate: { send: boolean; reason: string } = { send: true, reason: 'new' }, ok = true) {
  return {
    shouldSendAlert: vi.fn(async () => gate as never),
    sendOpsAlert: vi.fn(async () => (ok ? { ok: true } : { ok: false, error: 'slack down' })),
  };
}

describe('alertRevocationIncomplete', () => {
  it('persistence threshold is an hour from the original event', () => {
    expect(isPersistentFailure(NOW / 1000 - PERSISTENT_AFTER_SECONDS, NOW)).toBe(true);
    expect(isPersistentFailure(NOW / 1000 - PERSISTENT_AFTER_SECONDS + 1, NOW)).toBe(false);
    expect(isPersistentFailure(Number.NaN, NOW)).toBe(false);
  });

  it('a fresh failure is transient: no gate read, no alert', async () => {
    const d = deps();
    expect(await alertRevocationIncomplete({ ...base, eventCreated: NOW / 1000 - 60 }, d)).toEqual({ alerted: false, reason: 'transient' });
    expect(d.shouldSendAlert).not.toHaveBeenCalled();
    expect(d.sendOpsAlert).not.toHaveBeenCalled();
  });

  it('a persistent failure sends once, keyed per subscription, with the dedupe committed by sendOpsAlert', async () => {
    const d = deps();
    expect(await alertRevocationIncomplete(base, d)).toEqual({ alerted: true });
    const [, key, print] = d.shouldSendAlert.mock.calls[0] as unknown as [unknown, string, string];
    expect(key).toBe('stripe_revocation_incomplete:sub_1');
    expect(d.sendOpsAlert).toHaveBeenCalledWith(expect.objectContaining({ dedupe: { key, fingerprint: print }, alertKey: 'stripe_revocation_incomplete' }));
    expect((d.sendOpsAlert.mock.calls[0] as unknown as [{ subject: string }])[0].subject).toContain('2h');
  });

  it('the gate is daily: same subscription and failure, same day = same fingerprint; next day = new fingerprint', async () => {
    const d = deps();
    await alertRevocationIncomplete(base, d);
    await alertRevocationIncomplete({ ...base, nowMs: NOW + 3 * 3600_000 }, d);
    await alertRevocationIncomplete({ ...base, nowMs: NOW + 24 * 3600_000 }, d);
    const prints = d.shouldSendAlert.mock.calls.map((c) => (c as unknown as [unknown, string, string])[2]);
    expect(prints[0]).toBe(prints[1]);
    expect(prints[2]).not.toBe(prints[0]);
  });

  it('a suppressed gate sends nothing', async () => {
    const d = deps({ send: false, reason: 'suppressed' });
    expect(await alertRevocationIncomplete(base, d)).toEqual({ alerted: false, reason: 'suppressed' });
    expect(d.sendOpsAlert).not.toHaveBeenCalled();
  });

  it('no database: still alerts (fail open), without a dedupe commit', async () => {
    const d = deps();
    expect(await alertRevocationIncomplete({ ...base, sb: null }, d)).toEqual({ alerted: true });
    expect(d.shouldSendAlert).not.toHaveBeenCalled();
    expect(d.sendOpsAlert.mock.calls[0]).not.toHaveProperty('0.dedupe');
  });

  it('a failed Slack post or a throw is reported, never thrown', async () => {
    expect(await alertRevocationIncomplete(base, deps(undefined, false))).toEqual({ alerted: false, reason: 'delivery_failed' });
    const boom = { shouldSendAlert: vi.fn(async () => { throw new Error('db'); }), sendOpsAlert: vi.fn() };
    expect(await alertRevocationIncomplete(base, boom as never)).toEqual({ alerted: false, reason: 'error' });
  });
});
