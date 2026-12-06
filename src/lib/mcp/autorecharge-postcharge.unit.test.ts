/**
 * Regression tests for post-charge failure isolation in maybeAutoRecharge().
 *
 * Regression: paymentIntents.create(), applyCreditOnce(), markSuccess(), and
 * sendCreditReceiptEmail() all sat inside one try/catch whose catch block called
 * markFailure() — incrementing consecutive_failures, pausing auto-recharge, and
 * emailing the customer "your card was declined" even when Stripe HAD ALREADY
 * CHARGED the card (pi.status === 'succeeded') and only a post-charge DB/email
 * step threw.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  settingsRow: null as Record<string, unknown> | null,
  balanceRow: { balance: 20, chatgpt_spend_since_recharge: 0 } as Record<string, unknown> | null,
  rpcResult: { data: [{ claimed: true, reason: 'ok' }], error: null } as { data: unknown; error: { message: string } | null },
  updates: [] as Array<{ table: string; payload: Record<string, unknown> }>,
  updateError: null as { message: string } | null,
  createPI: vi.fn(),
  applyCreditOnce: vi.fn(),
  sendCreditReceiptEmail: vi.fn(),
  sendEmail: vi.fn(),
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
    paymentIntents: { create: (...args: unknown[]) => h.createPI(...args) },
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

import { maybeAutoRecharge } from './autorecharge';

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
  h.createPI.mockReset();
  h.applyCreditOnce.mockReset();
  h.sendCreditReceiptEmail.mockReset();
  h.sendEmail.mockReset();
  h.sendEmail.mockResolvedValue(true);
});

describe('maybeAutoRecharge post-charge failure isolation', () => {
  it('never calls markFailure, pauses, or emails "card declined" when Stripe succeeded but applyCreditOnce throws', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_charged_1', status: 'succeeded' });
    h.applyCreditOnce.mockRejectedValue(new Error('supabase write timeout'));

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res.charged).toBe(true);
    expect(res.reason).toBe('grant_pending_webhook');
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.updates.some((u) => u.payload.consecutive_failures === 2)).toBe(false);
    // Resets failure count and sets last_recharge_at so debounce holds while webhook backstop catches up
    expect(h.updates.some((u) => u.payload.consecutive_failures === 0 && typeof u.payload.last_recharge_at === 'string')).toBe(true);
  });

  it('never calls markFailure or emails "card declined" when Stripe + grant succeed but receipt email throws', async () => {
    h.createPI.mockResolvedValue({ id: 'pi_charged_2', status: 'succeeded' });
    h.applyCreditOnce.mockResolvedValue({ applied: true, newBalance: 520 });
    h.sendCreditReceiptEmail.mockRejectedValue(new Error('resend 503'));

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: true, credits: expect.any(Number), newBalance: 520 });
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
  });

  it('still calls markFailure, pauses at MAX_FAILURES, and emails user when Stripe paymentIntents.create actually declines', async () => {
    h.createPI.mockRejectedValue(new Error('Your card was declined'));

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'declined' });
    expect(h.updates.some((u) => u.payload.paused === true && u.payload.consecutive_failures === 2)).toBe(true);
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.sendEmail.mock.calls[0][0].subject).toMatch(/paused/i);
  });

  it('does not mark card declined or pause on ambiguous StripeConnectionError / StripeAPIError', async () => {
    const netErr = Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });
    h.createPI.mockRejectedValue(netErr);

    const res = await maybeAutoRecharge('buyer@example.com');

    expect(res).toEqual({ charged: false, reason: 'stripe_error' });
    expect(h.updates.some((u) => u.payload.paused === true)).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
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
