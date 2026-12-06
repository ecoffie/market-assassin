/**
 * Regression tests for maybeAutoRecharge() (#3130):
 * 1. Post-charge failure isolation (applyCreditOnce / markSuccess / receipt email throws never
 *    call markFailure, pause auto-recharge, or send "card declined").
 * 2. Affirmative card-failure evidence ONLY: StripeAuthenticationError, StripePermissionError,
 *    StripeInvalidRequestError, transport/5xx errors, and generic non-card exceptions never
 *    increment consecutive_failures, pause auto-recharge, or send "card declined".
 * 3. Persisted attempt identifier + Stripe idempotencyKey reuse + reconciliation of uncertain
 *    attempts (lost response + delayed webhook, post-charge grant error + delayed webhook,
 *    processing PI, KV/Stripe fail-closed) prevent double charges after debounce expires.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  settingsRow: null as Record<string, unknown> | null,
  balanceRow: { balance: 20, chatgpt_spend_since_recharge: 0 } as Record<string, unknown> | null,
  rpcResult: { data: [{ claimed: true, reason: 'ok' }], error: null } as { data: unknown; error: { message: string } | null },
  updates: [] as Array<{ table: string; payload: Record<string, unknown> }>,
  updateError: null as { message: string } | null,
  kvStore: new Map<string, unknown>(),
  kvSetCalls: [] as Array<{ key: string; val: unknown; opts: unknown }>,
  kvGetError: null as Error | null,
  kvSetError: null as Error | null,
  createPI: vi.fn(),
  listPI: vi.fn(),
  retrievePI: vi.fn(),
  applyCreditOnce: vi.fn(),
  sendCreditReceiptEmail: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (key: string) => {
      if (h.kvGetError) throw h.kvGetError;
      return h.kvStore.has(key) ? structuredClone(h.kvStore.get(key)) : null;
    }),
    set: vi.fn(async (key: string, val: unknown, opts?: unknown) => {
      if (h.kvSetError) throw h.kvSetError;
      h.kvSetCalls.push({ key, val: structuredClone(val), opts });
      h.kvStore.set(key, structuredClone(val));
      return 'OK';
    }),
    del: vi.fn(async (key: string) => {
      h.kvStore.delete(key);
      return 1;
    }),
  },
}));

vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'mcp_autorecharge') return { data: h.settingsRow, error: null };
            if (table === 'mcp_credit_balance') return { data: h.balanceRow, error: null };
            return { data: null, error: null };
          },
        }),
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: async () => {
          h.updates.push({ table, payload });
          return { error: h.updateError };
        },
      }),
    }),
    rpc: vi.fn(async () => h.rpcResult),
  }),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    paymentIntents: {
      create: (...args: unknown[]) => h.createPI(...args),
      list: (...args: unknown[]) => h.listPI(...args),
      retrieve: (...args: unknown[]) => h.retrievePI(...args),
    },
  }),
}));
vi.mock('@/lib/stripe/resolve-customer', () => ({ getOrCreateStripeCustomerId: vi.fn() }));
vi.mock('./credits', () => ({
  applyCreditOnce: (...args: unknown[]) => h.applyCreditOnce(...args),
  getBalance: vi.fn(),
}));
vi.mock('./credit-emails', () => ({
  sendCreditReceiptEmail: (...args: unknown[]) => h.sendCreditReceiptEmail(...args),
}));
vi.mock('@/lib/send-email', () => ({
  sendEmail: (...args: unknown[]) => h.sendEmail(...args),
}));

import {
  clearPendingAutoRechargeAttempt,
  isAffirmativeCardFailure,
  maybeAutoRecharge,
} from './autorecharge';

const ATTEMPT_KEY = 'mcp:autorecharge:attempt:buyer@example.com';

beforeEach(() => {
  h.settingsRow = {
    user_email: 'buyer@example.com',
    enabled: true,
    threshold_credits: 100,
    refill_package: 'refill',
    stripe_customer_id: 'cus_1',
    stripe_payment_method_id: 'pm_1',
    card_brand: 'visa',
    card_last4: '4242',
    paused: false,
    consecutive_failures: 1, // one prior decline — one more would pause + email "card declined"
    last_recharge_at: null,
  };
  h.balanceRow = { balance: 20, chatgpt_spend_since_recharge: 0 };
  h.rpcResult = { data: [{ claimed: true, reason: 'ok' }], error: null };
  h.updates.length = 0;
  h.updateError = null;
  h.kvStore.clear();
  h.kvSetCalls = [];
  h.kvGetError = null;
  h.kvSetError = null;
  h.createPI.mockReset();
  h.listPI.mockReset();
  h.listPI.mockResolvedValue({ data: [] });
  h.retrievePI.mockReset();
  h.applyCreditOnce.mockReset();
  h.sendCreditReceiptEmail.mockReset();
  h.sendEmail.mockReset();
  h.sendEmail.mockResolvedValue(true);
});

describe('isAffirmativeCardFailure', () => {
  it('returns true only for affirmative card-failure evidence', () => {
    expect(isAffirmativeCardFailure({ type: 'StripeCardError', message: 'Your card was declined' })).toBe(true);
    expect(isAffirmativeCardFailure({ rawType: 'card_error' })).toBe(true);
    expect(isAffirmativeCardFailure({ decline_code: 'insufficient_funds' })).toBe(true);
    expect(isAffirmativeCardFailure({ code: 'expired_card' })).toBe(true);
    expect(isAffirmativeCardFailure({ raw: { type: 'card_error' } })).toBe(true);
  });

  it('returns false for auth, permission, invalid-request, transport, and generic errors', () => {
    expect(isAffirmativeCardFailure({ type: 'StripeAuthenticationError', message: 'Invalid API Key' })).toBe(false);
    expect(isAffirmativeCardFailure({ type: 'StripePermissionError', message: 'No permission' })).toBe(false);
    expect(isAffirmativeCardFailure({ type: 'StripeInvalidRequestError', message: 'No such customer' })).toBe(false);
    expect(isAffirmativeCardFailure({ type: 'StripeConnectionError', message: 'socket hang up' })).toBe(false);
    expect(isAffirmativeCardFailure({ type: 'StripeAPIError', message: '500' })).toBe(false);
    expect(isAffirmativeCardFailure({ type: 'StripeRateLimitError', message: '429' })).toBe(false);
    expect(isAffirmativeCardFailure(new Error('Your card was declined'))).toBe(false);
    expect(isAffirmativeCardFailure(new Error('STRIPE_SECRET_KEY is not set'))).toBe(false);
    expect(isAffirmativeCardFailure(null)).toBe(false);
  });
});

describe('maybeAutoRecharge post-charge failure isolation & affirmative card declines', () => {
  it('never calls markFailure, pauses, or emails "card declined" when Stripe succeeded but applyCreditOnce throws, and retains pending attempt with pi.id', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_charged_1', status: 'succeeded' });
    h.applyCreditOnce.mockRejectedValue(new Error('supabase write timeout'));

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res.charged).toBe(true);
    expect(res.reason).toBe('grant_pending_webhook');
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.updates.some((u) => u.payload.consecutive_failures === 2)).toBe(false);
    expect(h.updates.some((u) => u.payload.consecutive_failures === 0 && typeof u.payload.last_recharge_at === 'string')).toBe(true);
    expect(h.kvStore.get(ATTEMPT_KEY)).toMatchObject({ paymentIntentId: 'pi_charged_1' });
  });

  it('never calls markFailure or emails "card declined" when Stripe + grant succeed but receipt email throws', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_charged_2', status: 'succeeded' });
    h.applyCreditOnce.mockResolvedValue({ applied: true, newBalance: 520 });
    h.sendCreditReceiptEmail.mockRejectedValue(new Error('resend 503'));

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('calls markFailure, pauses at MAX_FAILURES, emails user, and clears pending attempt on affirmative StripeCardError', async () => {
    const cardErr = Object.assign(new Error('Your card was declined'), {
      type: 'StripeCardError',
      code: 'card_declined',
      decline_code: 'insufficient_funds',
    });
    h.createPI.mockRejectedValue(cardErr);

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'declined' });
    expect(h.updates.some((u) => u.payload.paused === true && u.payload.consecutive_failures === 2)).toBe(true);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.sendEmail.mock.calls[0][0].subject).toMatch(/paused/i);
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('does NOT mark card declined, pause, or send decline email on StripeAuthenticationError / StripePermissionError / generic non-card exceptions', async () => {
    for (const nonCardErr of [
      Object.assign(new Error('Invalid API Key provided'), { type: 'StripeAuthenticationError' }),
      Object.assign(new Error('Restricted key lacks permission'), { type: 'StripePermissionError' }),
      Object.assign(new Error('No such customer: cus_1'), { type: 'StripeInvalidRequestError' }),
      new Error('STRIPE_SECRET_KEY is not configured'),
    ]) {
      h.updates.length = 0;
      h.sendEmail.mockClear();
      h.kvStore.clear();
      h.createPI.mockRejectedValueOnce(nonCardErr);

      const res = await maybeAutoRecharge('buyer@example.com');

      expect(res).toEqual({ charged: false, reason: 'stripe_error' });
      expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
      expect(h.updates.some((u) => u.payload.consecutive_failures === 2)).toBe(false);
      expect(h.sendEmail).not.toHaveBeenCalled();
    }
  });

  it('does not mark card declined or pause on ambiguous StripeConnectionError / StripeAPIError', async () => {
    const netErr = Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });
    h.createPI.mockRejectedValue(netErr);

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'stripe_error' });
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(true);
  });

  it('does not mark card declined when PaymentIntent returns status=processing', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_proc_1', status: 'processing' });

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'processing' });
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.kvStore.get(ATTEMPT_KEY)).toMatchObject({ paymentIntentId: 'pi_proc_1' });
  });

  it('still succeeds cleanly when markSuccess returns a Supabase error after charge + grant', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_charged_3', status: 'succeeded' });
    h.applyCreditOnce.mockResolvedValue({ applied: true, newBalance: 1020 });
    h.updateError = { message: 'transient update error' };

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: true, credits: expect.any(Number), newBalance: 1020 });
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
  });

  it('fails closed with claim_error without calling Stripe when mcp_autorecharge_claim RPC errors', async () => {
    h.rpcResult = { data: null, error: { message: 'db lock timeout' } };

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'claim_error' });
    expect(h.createPI).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});

describe('maybeAutoRecharge persisted attempt idempotency & lost-response reconciliation (#3130)', () => {
  it('lost response + delayed webhook: reconciles the succeeded PI after debounce expires without creating a second PaymentIntent', async () => {
    // Attempt 1: Stripe accepts & charges pi_lost_1, but response is lost over the wire.
    h.createPI.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
    );
    const first = await maybeAutoRecharge('buyer@example.com');
    expect(first).toEqual({ charged: false, reason: 'stripe_error' });
    expect(h.createPI).toHaveBeenCalledTimes(1);

    const [createParams, createOpts] = h.createPI.mock.calls[0] as [
      { metadata: { attempt_id: string } },
      { idempotencyKey: string },
    ];
    const attemptId = createParams.metadata.attempt_id;
    expect(attemptId).toMatch(/^autorecharge_/);
    expect(createOpts).toEqual({ idempotencyKey: attemptId });
    expect(h.kvStore.get(ATTEMPT_KEY)).toMatchObject({ attemptId });

    // Debounce expires, webhook is STILL delayed (balance still 20 < 100).
    // Attempt 2 reconciles via Stripe paymentIntents.list, finds pi_lost_1 succeeded, and grants credits WITHOUT calling create() again.
    h.listPI.mockResolvedValueOnce({
      data: [{ id: 'pi_lost_1', status: 'succeeded', metadata: { type: 'mcp_autorecharge', attempt_id: attemptId } }],
    });
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.createPI).toHaveBeenCalledTimes(1); // NEVER created a second PaymentIntent!
    expect(h.applyCreditOnce).toHaveBeenCalledWith('pi_lost_1', 'buyer@example.com', expect.any(Number), 'auto_recharge');
    expect(h.sendCreditReceiptEmail).toHaveBeenCalledTimes(1);
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('lost response where Stripe list finds no PI yet: reuses the exact same persisted attemptId as idempotencyKey', async () => {
    h.createPI.mockRejectedValueOnce(
      Object.assign(new Error('network reset'), { type: 'StripeConnectionError' }),
    );
    await maybeAutoRecharge('buyer@example.com');
    const firstKey = (h.createPI.mock.calls[0][1] as { idempotencyKey: string }).idempotencyKey;

    // On retry after debounce, paymentIntents.list returns empty → reuses firstKey as idempotencyKey.
    h.listPI.mockResolvedValueOnce({ data: [] });
    h.createPI.mockResolvedValueOnce({ id: 'pi_idempotent_1', status: 'succeeded' });
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.createPI).toHaveBeenCalledTimes(2);
    const secondKey = (h.createPI.mock.calls[1][1] as { idempotencyKey: string }).idempotencyKey;
    expect(secondKey).toBe(firstKey);
    expect((h.createPI.mock.calls[1][0] as { metadata: { attempt_id: string } }).metadata.attempt_id).toBe(firstKey);
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('post-charge applyCreditOnce failure + delayed webhook past debounce: reconciles by saved paymentIntentId without creating a second charge', async () => {
    h.createPI.mockResolvedValueOnce({ id: 'pi_grant_retry_1', status: 'succeeded' });
    h.applyCreditOnce.mockRejectedValueOnce(new Error('supabase timeout'));

    const first = await maybeAutoRecharge('buyer@example.com');
    expect(first).toEqual({ charged: true, credits: expect.any(Number), reason: 'grant_pending_webhook' });

    // Debounce expires, webhook still delayed → reconciles via paymentIntents.retrieve('pi_grant_retry_1')
    h.retrievePI.mockResolvedValueOnce({ id: 'pi_grant_retry_1', status: 'succeeded' });
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.retrievePI).toHaveBeenCalledWith('pi_grant_retry_1');
    expect(h.createPI).toHaveBeenCalledTimes(1); // zero duplicate PaymentIntents
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('delayed webhook already granted pi_lost_1 before next run: clears stale pending attempt and does not double-charge or double-receipt', async () => {
    h.createPI.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
    );
    await maybeAutoRecharge('buyer@example.com');
    const attemptId = (h.createPI.mock.calls[0][1] as { idempotencyKey: string }).idempotencyKey;

    h.listPI.mockResolvedValueOnce({
      data: [{ id: 'pi_lost_already_granted', status: 'succeeded', metadata: { attempt_id: attemptId } }],
    });
    h.applyCreditOnce.mockResolvedValueOnce({ applied: false, newBalance: 20 });

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: false, newBalance: 20, reason: 'reconciled_already_granted' });
    expect(h.createPI).toHaveBeenCalledTimes(1);
    expect(h.sendCreditReceiptEmail).not.toHaveBeenCalled();
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('fails closed without calling Stripe when attempt store (KV) read or write errors, or when Stripe reconciliation errors', async () => {
    h.kvGetError = new Error('kv timeout');
    expect(await maybeAutoRecharge('buyer@example.com')).toEqual({ charged: false, reason: 'attempt_store_error' });
    expect(h.createPI).not.toHaveBeenCalled();

    h.kvGetError = null;
    h.kvSetError = new Error('kv write failed');
    expect(await maybeAutoRecharge('buyer@example.com')).toEqual({ charged: false, reason: 'attempt_store_error' });
    expect(h.createPI).not.toHaveBeenCalled();

    h.kvSetError = null;
    h.kvStore.set(ATTEMPT_KEY, {
      attemptId: 'autorecharge_existing',
      userEmail: 'buyer@example.com',
      customerId: 'cus_1',
      paymentMethodId: 'pm_1',
      packageId: 'refill',
      credits: 500,
      amountCents: 9900,
      createdAt: Date.now() - 120_000,
    });
    h.listPI.mockRejectedValueOnce(new Error('stripe 503'));
    expect(await maybeAutoRecharge('buyer@example.com')).toEqual({ charged: false, reason: 'reconcile_error' });
    expect(h.createPI).not.toHaveBeenCalled();
  });

  it('clearPendingAutoRechargeAttempt only clears matching attemptId (stale webhook never wipes a newer attempt)', async () => {
    h.kvStore.set(ATTEMPT_KEY, { attemptId: 'autorecharge_new' });
    await clearPendingAutoRechargeAttempt('buyer@example.com', 'autorecharge_old');
    expect(h.kvStore.get(ATTEMPT_KEY)).toEqual({ attemptId: 'autorecharge_new' });

    await clearPendingAutoRechargeAttempt('buyer@example.com', 'autorecharge_new');
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('paginates Stripe paymentIntents.list across has_more pages and reconciles an accepted PI on page 2 even after payment method changed', async () => {
    // Attempt 1 on pm_1: response lost over the wire.
    h.createPI.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
    );
    expect(await maybeAutoRecharge('buyer@example.com')).toEqual({ charged: false, reason: 'stripe_error' });
    const attemptId = (h.createPI.mock.calls[0][1] as { idempotencyKey: string }).idempotencyKey;

    // Customer swaps saved card to pm_2 before the next run.
    h.settingsRow!.stripe_payment_method_id = 'pm_2';

    // Page 1 has unrelated intents with has_more: true; page 2 contains the accepted PI for attemptId.
    h.listPI
      .mockResolvedValueOnce({
        data: [{ id: 'pi_other_1', status: 'succeeded', metadata: { attempt_id: 'other' } }],
        has_more: true,
      })
      .mockResolvedValueOnce({
        data: [{ id: 'pi_page2_accepted', status: 'succeeded', metadata: { attempt_id: attemptId } }],
        has_more: false,
      });
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.listPI).toHaveBeenCalledTimes(2);
    expect(h.listPI.mock.calls[1][0]).toMatchObject({ starting_after: 'pi_other_1' });
    expect(h.createPI).toHaveBeenCalledTimes(1); // NEVER created a duplicate charge on pm_2!
    expect(h.applyCreditOnce).toHaveBeenCalledWith('pi_page2_accepted', 'buyer@example.com', expect.any(Number), 'auto_recharge');
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
  });

  it('leaves the attempt pending (never creates a fresh charge) when Stripe pagination is incomplete even if payment method changed', async () => {
    h.createPI.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
    );
    await maybeAutoRecharge('buyer@example.com');
    h.settingsRow!.stripe_payment_method_id = 'pm_2';

    // Simulate a stalled/capped list (has_more stays true across all pages with no match).
    let idx = 0;
    h.listPI.mockImplementation(async () => ({
      data: [{ id: `pi_unrelated_${++idx}`, status: 'succeeded', metadata: {} }],
      has_more: true,
    }));

    const second = await maybeAutoRecharge('buyer@example.com');
    expect(second).toEqual({ charged: false, reason: 'attempt_pending' });
    expect(h.createPI).toHaveBeenCalledTimes(1); // did NOT create a second charge
    expect(h.kvStore.has(ATTEMPT_KEY)).toBe(true); // kept durable for later reconciliation
  });

  it('keeps unresolved attempts durable beyond 24h (no KV TTL) and reconciles an unresolved charge past the 24h boundary without double-charging', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      // Attempt 1 returns status=processing (or lost response); persisted WITHOUT any KV TTL.
      h.createPI.mockResolvedValueOnce({ id: 'pi_slow_bank_1', status: 'processing' });
      const first = await maybeAutoRecharge('buyer@example.com');
      expect(first).toEqual({ charged: false, reason: 'processing' });
      expect(h.kvSetCalls.length).toBeGreaterThan(0);
      for (const call of h.kvSetCalls) {
        expect(call.opts).toBeUndefined(); // durable: no 24h ex TTL!
      }

      // Advance > 24 hours (e.g., 30 hours outage/delay past Stripe's 24h idempotency window).
      vi.setSystemTime(new Date('2026-01-02T06:00:00Z'));

      // Still processing at 30h → stays pending, NEVER creates a second charge.
      h.retrievePI.mockResolvedValueOnce({ id: 'pi_slow_bank_1', status: 'processing' });
      const stillProcessing = await maybeAutoRecharge('buyer@example.com');
      expect(stillProcessing).toEqual({ charged: false, reason: 'attempt_pending' });
      expect(h.createPI).toHaveBeenCalledTimes(1);
      expect(h.kvStore.has(ATTEMPT_KEY)).toBe(true);

      // Finally settles at 36h → reconciles and grants credits once without creating a second charge.
      vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
      h.retrievePI.mockResolvedValueOnce({ id: 'pi_slow_bank_1', status: 'succeeded' });
      h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });
      const settled = await maybeAutoRecharge('buyer@example.com');
      expect(settled).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
      expect(h.createPI).toHaveBeenCalledTimes(1);
      expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lost response past the 24h boundary reconciles via Stripe list before permitting any new intent (never double-charges)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

      h.createPI.mockRejectedValueOnce(
        Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' }),
      );
      expect(await maybeAutoRecharge('buyer@example.com')).toEqual({ charged: false, reason: 'stripe_error' });
      const attemptId = (h.createPI.mock.calls[0][1] as { idempotencyKey: string }).idempotencyKey;

      // Advance > 24 hours (26h later): durable KV record still forces reconciliation.
      vi.setSystemTime(new Date('2026-01-02T02:00:00Z'));
      h.listPI.mockResolvedValueOnce({
        data: [{ id: 'pi_lost_over_24h', status: 'succeeded', metadata: { attempt_id: attemptId } }],
        has_more: false,
      });
      h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 520 });

      const reconciled = await maybeAutoRecharge('buyer@example.com');
      expect(reconciled).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
      expect(h.createPI).toHaveBeenCalledTimes(1); // NEVER created a second charge
      expect(h.applyCreditOnce).toHaveBeenCalledWith('pi_lost_over_24h', 'buyer@example.com', expect.any(Number), 'auto_recharge');
      expect(h.kvStore.has(ATTEMPT_KEY)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
