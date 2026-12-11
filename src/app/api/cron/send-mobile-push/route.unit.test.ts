/**
 * /api/cron/send-mobile-push claim / retry / deduplication regressions (Reviewer B on #1916):
 * - Interrupted claim (stale `status='claimed'` past PUSH_CLAIM_LEASE_MS) is reclaimed via CAS and retried.
 * - Live claim (`status='claimed'` within lease) is skipped so an active worker is never double-notified.
 * - Definitively failed send (`status='failed'`, `sent_count=0`) is retried cleanly on a subsequent run.
 * - Partial send (`sent_count > 0`, `status='sent'`) and ambiguous throw (`status='ambiguous'`) stay deduplicated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = {
  tokens: [] as Array<{ id: number; user_email: string; token: string; platform: 'ios' | 'android'; disabled_at: string | null }>,
  alerts: [] as Array<{ user_email: string; alert_date: string; alert_type: string; delivery_status: string; opportunities_count: number }>,
  logs: [] as Array<{ user_email: string; push_date: string; push_type: string; status: string; sent_count: number; error: string | null; created_at: string }>,
  failLogUpdateStatuses: new Set<string>(),
  ownershipChange: null as (() => void) | null,
  tokenReads: 0,
};

const sendPushToDevices = vi.fn();
const reportCronOutcome = vi.fn(async () => undefined);

vi.mock('@/lib/cron/cron-request-auth', () => ({
  authorizeCronRequest: vi.fn(async () => ({ ok: true, mode: 'cron' })),
}));
vi.mock('@/lib/cron-self-report', () => ({
  reportCronOutcome: (...args: unknown[]) => reportCronOutcome(...args),
}));
vi.mock('@/lib/push/send', () => ({
  pushProvidersConfigured: () => ({ ios: true, android: true }),
  sendPushToDevices: (...args: unknown[]) => sendPushToDevices(...args),
}));

function makeDb() {
  return {
    from: (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let mode: 'select' | 'insert' | 'update' = 'select';
      let payload: Record<string, unknown> | null = null;
      let rangeBounds: [number, number] | null = null;
      const rowsRef = () =>
        table === 'mobile_push_tokens'
          ? state.tokens
          : table === 'alert_log'
            ? state.alerts
            : state.logs;

      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.order = () => q;
      q.is = (col: string, val: unknown) => { filters.push((r) => r[col] === val); return q; };
      q.eq = (col: string, val: unknown) => { filters.push((r) => r[col] === val); return q; };
      q.in = (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return q; };
      q.range = (a: number, b: number) => { rangeBounds = [a, b]; return q; };
      q.insert = (row: Record<string, unknown>) => { mode = 'insert'; payload = row; return q; };
      q.update = (vals: Record<string, unknown>) => { mode = 'update'; payload = vals; return q; };
      q.then = (resolve: (v: unknown) => void) => {
        const list = rowsRef() as unknown as Array<Record<string, unknown>>;
        if (mode === 'insert' && payload) {
          if (table === 'mobile_push_log') {
            const dup = list.some((r) =>
              r.user_email === payload!.user_email &&
              r.push_date === payload!.push_date &&
              r.push_type === payload!.push_type,
            );
            if (dup) return resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
            list.push({
              sent_count: 0,
              error: null,
              created_at: new Date().toISOString(),
              ...payload,
            });
            return resolve({ data: [payload], error: null });
          }
          list.push(payload);
          return resolve({ data: [payload], error: null });
        }
        if (table === 'mobile_push_tokens' && ++state.tokenReads === 2) state.ownershipChange?.();
        const matched = list.filter((r) => filters.every((f) => f(r)));
        if (mode === 'update' && payload) {
          if (table === 'mobile_push_log' && typeof payload.status === 'string' && state.failLogUpdateStatuses.has(payload.status)) {
            return resolve({ data: null, error: { message: `simulated ${payload.status} write failure` } });
          }
          matched.forEach((r) => Object.assign(r, payload));
          return resolve({ data: matched.map((r) => ({ ...r })), error: null });
        }
        const out = rangeBounds ? matched.slice(rangeBounds[0], rangeBounds[1] + 1) : matched;
        return resolve({ data: out.map((r) => ({ ...r })), error: null });
      };
      return q;
    },
  };
}

vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => makeDb(),
}));

const { GET, PUSH_CLAIM_LEASE_MS } = await import('./route');

const DATE = '2029-06-15';
const call = (qs = `?date=${DATE}`) =>
  GET(new NextRequest(`https://getmindy.ai/api/cron/send-mobile-push${qs}`, { headers: { authorization: 'Bearer test' } }));

beforeEach(() => {
  state.tokens = [
    { id: 1, user_email: 'alice@example.com', token: 'tok-alice-1234567890123456', platform: 'ios', disabled_at: null },
  ];
  state.alerts = [
    { user_email: 'alice@example.com', alert_date: DATE, alert_type: 'daily', delivery_status: 'sent', opportunities_count: 3 },
  ];
  state.logs = [];
  state.failLogUpdateStatuses = new Set();
  state.ownershipChange = null;
  state.tokenReads = 0;
  vi.clearAllMocks();
  vi.stubEnv('MOBILE_PUSH_ENABLED', 'true');
  vi.useFakeTimers({ now: new Date('2029-06-15T14:00:00.000Z') });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('/api/cron/send-mobile-push claim, retry, and deduplication', () => {
  it.each(['sign-out', 'reassignment'])('does not send a stale push after %s', async (change) => {
    state.ownershipChange = () => {
      if (change === 'sign-out') state.tokens[0].disabled_at = new Date().toISOString();
      else state.tokens[0].user_email = 'new-owner@example.com';
    };

    const response = await call();
    expect(response.status).toBe(200);
    expect(sendPushToDevices).not.toHaveBeenCalled();
    expect(state.logs[0]).toMatchObject({ status: 'no_device', sent_count: 0 });
  });

  it('skips a live in-flight claim within lease, then reclaims and sends after lease expiry (interrupted worker)', async () => {
    // Worker 1 inserted a claim at 14:00:00Z and died before sending.
    state.logs.push({
      user_email: 'alice@example.com',
      push_date: DATE,
      push_type: 'daily_alert',
      status: 'claimed',
      sent_count: 0,
      error: null,
      created_at: new Date('2029-06-15T14:00:00.000Z').toISOString(),
    });

    // 1 minute later (still within lease): Worker 2 MUST skip so it never duplicates a live worker.
    vi.advanceTimersByTime(60_000);
    const liveRes = await call();
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).not.toHaveBeenCalled();

    // After lease expires: Worker 3 atomically reclaims the stale claim and delivers the push.
    vi.advanceTimersByTime(PUSH_CLAIM_LEASE_MS);
    sendPushToDevices.mockResolvedValueOnce({ devices: 1, sent: 1, failed: 0, disabled: 0, errors: [] });
    const retryRes = await call();
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ pending: 1, pushedUsers: 1, sentDevices: 1 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
    expect(state.logs[0]).toMatchObject({ status: 'sent', sent_count: 1 });

    // Next run sees status='sent' and deduplicates cleanly.
    const afterRes = await call();
    expect(await afterRes.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
  });

  it('retries a definitively failed attempt (sent_count=0) and deduplicates a partial send (sent_count>0)', async () => {
    // Run 1: all devices failed (sent=0, failed=2) -> status='failed', retryable.
    sendPushToDevices.mockResolvedValueOnce({ devices: 2, sent: 0, failed: 2, disabled: 0, errors: ['APNs 503'] });
    const run1 = await call();
    expect(await run1.json()).toMatchObject({ pushedUsers: 0, failedUsers: 1 });
    expect(state.logs[0]).toMatchObject({ status: 'failed', sent_count: 0 });

    // Run 2: retries the definitively failed user; 1 device succeeds and 1 fails (partial send -> status='sent', sent_count=1).
    sendPushToDevices.mockResolvedValueOnce({ devices: 2, sent: 1, failed: 1, disabled: 0, errors: ['FCM timeout'] });
    const run2 = await call();
    expect(await run2.json()).toMatchObject({ pending: 1, pushedUsers: 1, sentDevices: 1 });
    expect(state.logs[0]).toMatchObject({ status: 'sent', sent_count: 1 });

    // Run 3: partial send MUST stay deduplicated (user already got notified on 1 device).
    const run3 = await call();
    expect(await run3.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(2);
  });

  it('records ambiguous status when sendPushToDevices throws mid-dispatch and retains deduplication on retry', async () => {
    sendPushToDevices.mockRejectedValueOnce(new Error('network reset after partial dispatch'));
    const run1 = await call();
    expect(run1.status).toBe(200);
    expect(await run1.json()).toMatchObject({ pushedUsers: 0, failedUsers: 1 });
    expect(state.logs[0]).toMatchObject({ status: 'ambiguous', sent_count: 0 });

    // Subsequent run MUST NOT re-push an ambiguous send.
    vi.advanceTimersByTime(PUSH_CLAIM_LEASE_MS + 60_000);
    const run2 = await call();
    expect(await run2.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
  });

  // Reviewer B on #1916 (@0441616f) item 2: provider success followed by failed status write leaves
  // status='dispatching' (persisted BEFORE the provider call); a later retry past lease MUST NOT resend.
  it('persists dispatching before provider call so a failed final status write never duplicates on retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Verify row is already 'dispatching' in DB BEFORE sendPushToDevices executes.
    let statusAtDispatchTime: string | null = null;
    sendPushToDevices.mockImplementationOnce(async () => {
      statusAtDispatchTime = state.logs[0]?.status ?? null;
      return { devices: 1, sent: 1, failed: 0, disabled: 0, errors: [] };
    });
    // Simulate DB failure when writing the final status='sent' after provider already accepted the push.
    state.failLogUpdateStatuses.add('sent');

    const run1 = await call();
    expect(run1.status).toBe(200);
    expect(statusAtDispatchTime).toBe('dispatching');
    expect(await run1.json()).toMatchObject({ pushedUsers: 1, statusWriteFailures: 1 });
    expect(state.logs[0]).toMatchObject({ status: 'dispatching' });
    expect(reportCronOutcome).toHaveBeenCalledWith('send-mobile-push', 'partial', expect.stringMatching(/status write failure/));

    // Later retry WELL PAST PUSH_CLAIM_LEASE_MS MUST NOT reclaim 'dispatching' or resend the push.
    state.failLogUpdateStatuses.clear();
    vi.advanceTimersByTime(PUSH_CLAIM_LEASE_MS * 3);
    const run2 = await call();
    expect(run2.status).toBe(200);
    expect(await run2.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
  });

  it('keeps pre-dispatch barrier failure reclaimable (never called provider) and treats provider timeouts as ambiguous', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Fail transitioning claimed -> dispatching: provider MUST NOT be called, and row stays claimed.
    state.failLogUpdateStatuses.add('dispatching');
    const run1 = await call();
    expect(await run1.json()).toMatchObject({ pending: 1, pushedUsers: 0, failedUsers: 1 });
    expect(sendPushToDevices).not.toHaveBeenCalled();
    expect(state.logs[0]).toMatchObject({ status: 'claimed' });

    // After lease expires and DB recovers, the un-dispatched claim is reclaimed cleanly.
    state.failLogUpdateStatuses.clear();
    vi.advanceTimersByTime(PUSH_CLAIM_LEASE_MS + 1000);
    // Provider returns a timeout (uncertain delivery): must record 'ambiguous' and NOT resend on retry.
    sendPushToDevices.mockResolvedValueOnce({ devices: 1, sent: 0, failed: 1, disabled: 0, errors: ['timeout'] });
    const run2 = await call();
    expect(await run2.json()).toMatchObject({ pending: 1, pushedUsers: 0, failedUsers: 1 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
    expect(state.logs[0]).toMatchObject({ status: 'ambiguous' });

    vi.advanceTimersByTime(PUSH_CLAIM_LEASE_MS * 2);
    const run3 = await call();
    expect(await run3.json()).toMatchObject({ pending: 0, pushedUsers: 0 });
    expect(sendPushToDevices).toHaveBeenCalledTimes(1);
  });
});
