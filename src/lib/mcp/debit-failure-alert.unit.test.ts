/**
 * #1972 Reviewer A: a debit outage must not make paid calls free SILENTLY. alertDebitFailed posts a deduped ops alert
 * (one per tool per UTC hour), fails open on the dedupe store, never throws and never holds the result up for long.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { sendOpsAlert, shouldSendAlert } = vi.hoisted(() => ({ sendOpsAlert: vi.fn(), shouldSendAlert: vi.fn() }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));
vi.mock('@/lib/ops-alert-dedup', async (orig) => ({ ...(await (orig() as Promise<Record<string, unknown>>)), shouldSendAlert }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({}) }));

import { alertDebitFailed, resetDebitFailureAlertMemo, ALERT_TIMEOUT_MS } from './debit-failure-alert';

const T0 = new Date('2026-01-15T10:05:00Z');
const info = (toolName = 'search_sam_opportunities') => ({ toolName, error: 'debitCredits failed: statement timeout <x>', charge: 5, payer: 'personal', channel: 'chatgpt' });

beforeEach(() => {
  resetDebitFailureAlertMemo();
  sendOpsAlert.mockReset().mockResolvedValue({ ok: true });
  shouldSendAlert.mockReset().mockResolvedValue({ send: true, reason: 'new' });
});
afterEach(() => vi.useRealTimers());

describe('alertDebitFailed', () => {
  it('posts once, with a per-tool dedupe key committed by sendOpsAlert, and what to reconcile', async () => {
    await alertDebitFailed(info(), T0);
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    const a = sendOpsAlert.mock.calls[0][0];
    expect(a.subject).toBe('MCP debit failed: search_sam_opportunities delivered free');
    expect(a.dedupe.key).toBe('mcp-debit-failed:search_sam_opportunities');
    expect(shouldSendAlert.mock.calls[0][1]).toBe(a.dedupe.key);
    expect(shouldSendAlert.mock.calls[0][2]).toBe(a.dedupe.fingerprint);
    expect(a.html).toMatch(/debit_failed[\s\S]*mcp_credit_ledger/);
    expect(a.html).toContain('statement timeout &lt;x&gt;'); // escaped
    expect(a.html).not.toMatch(/@/); // no customer email in the post
  });

  it('at most one per tool per hour: a burst in the same hour posts once; the next hour and another tool post again', async () => {
    for (let i = 0; i < 5; i++) await alertDebitFailed(info(), new Date(T0.getTime() + i * 60_000));
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    expect(shouldSendAlert).toHaveBeenCalledTimes(1); // the in-instance memo spares the store
    await alertDebitFailed(info('get_award_detail'), T0);
    await alertDebitFailed(info(), new Date('2026-01-15T11:00:00Z'));
    expect(sendOpsAlert).toHaveBeenCalledTimes(3);
    expect(sendOpsAlert.mock.calls[2][0].dedupe.fingerprint).not.toBe(sendOpsAlert.mock.calls[0][0].dedupe.fingerprint);
  });

  it('another instance already sent this hour (store says suppressed) → no post', async () => {
    shouldSendAlert.mockResolvedValue({ send: false, reason: 'suppressed' });
    await alertDebitFailed(info(), T0);
    expect(sendOpsAlert).not.toHaveBeenCalled();
  });

  it('the dedupe store is down → fails OPEN and posts', async () => {
    shouldSendAlert.mockRejectedValue(new Error('db down'));
    await alertDebitFailed(info(), T0);
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
  });

  it('an undelivered post ({ ok: false }) is retried by the next failure in the same hour', async () => {
    sendOpsAlert.mockResolvedValueOnce({ ok: false, error: 'channel unset' });
    await alertDebitFailed(info(), T0);
    await alertDebitFailed(info(), new Date(T0.getTime() + 60_000));
    expect(sendOpsAlert).toHaveBeenCalledTimes(2);
    await alertDebitFailed(info(), new Date(T0.getTime() + 120_000)); // delivered last time → memo holds
    expect(sendOpsAlert).toHaveBeenCalledTimes(2);
  });

  it('a failing Slack post never throws', async () => {
    sendOpsAlert.mockRejectedValue(new Error('slack down'));
    await expect(alertDebitFailed(info(), T0)).resolves.toBeUndefined();
  });

  it('a hanging post holds the caller for at most ALERT_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    sendOpsAlert.mockReturnValue(new Promise(() => {}));
    let done = false;
    const p = alertDebitFailed(info(), T0).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(ALERT_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });
});
