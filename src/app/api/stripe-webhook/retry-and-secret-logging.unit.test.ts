/**
 * Regression tests for /api/stripe-webhook:
 * 1. A failed webhook delivery (e.g. transient DB error in applyCreditOnce during
 *    payment_intent.succeeded auto-recharge backstop) must NOT stay in processedEvents and
 *    cause Stripe retries on the same warm instance to return 200 { duplicate: true }
 *    without granting credits.
 * 2. Webhook startup/request logging must NEVER print prefixes or characters of
 *    STRIPE_WEBHOOK_SECRET or STRIPE_TEST_WEBHOOK_SECRET.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  applyCreditOnce: vi.fn(),
  sendCreditReceiptEmail: vi.fn(async () => undefined),
}));

vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = {
      constructEvent: (body: string) => JSON.parse(body),
    };
  }
  return { default: FakeStripe };
});

vi.mock('@/lib/mcp/credits', () => ({
  applyCreditOnce: (...args: unknown[]) => h.applyCreditOnce(...args),
}));

vi.mock('@/lib/mcp/credit-emails', () => ({
  sendCreditReceiptEmail: (...args: unknown[]) => h.sendCreditReceiptEmail(...args),
}));

vi.mock('@/lib/mcp/autorecharge', () => ({
  MCP_AUTORECHARGE_PI_TYPE: 'mcp_autorecharge',
  handleAutoRechargeSetup: vi.fn(async () => false),
}));

function piSucceededEvent(eventId: string, piId: string) {
  return {
    id: eventId,
    type: 'payment_intent.succeeded',
    livemode: true,
    data: {
      object: {
        id: piId,
        amount: 2900,
        metadata: {
          type: 'mcp_autorecharge',
          user_email: 'buyer@example.com',
          package: 'refill',
          credits: '1000',
        },
      },
    },
  };
}

function makeRequest(event: unknown) {
  return new NextRequest('http://localhost/api/stripe-webhook', {
    method: 'POST',
    body: JSON.stringify(event),
    headers: { 'stripe-signature': 't=1,v1=sig' },
  });
}

beforeEach(() => {
  vi.resetModules();
  h.applyCreditOnce.mockReset();
  h.sendCreditReceiptEmail.mockReset();
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_LIVE_SECRET_DO_NOT_LOG_12345');
  vi.stubEnv('STRIPE_TEST_WEBHOOK_SECRET', 'whsec_TEST_SECRET_DO_NOT_LOG_67890');
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_dummy');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/stripe-webhook retry safety and secret logging', () => {
  it('allows Stripe retry on the same warm instance when the first delivery throws, then dedupes after success', async () => {
    const { POST } = await import('./route');
    const evt = piSucceededEvent('evt_retry_after_throw_1', 'pi_retry_1');

    // Delivery 1: transient DB failure in applyCreditOnce
    h.applyCreditOnce.mockRejectedValueOnce(new Error('supabase transient timeout'));
    await expect(POST(makeRequest(evt))).rejects.toThrow(/supabase transient timeout/);

    // Delivery 2 (Stripe retry on same warm instance): must NOT be treated as duplicate!
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 1000 });
    const res2 = await POST(makeRequest(evt));
    const json2 = await res2.json();
    expect(res2.status).toBe(200);
    expect(json2).toMatchObject({ received: true, mcp_autorecharge: true });
    expect(json2.duplicate).toBeUndefined();
    expect(h.applyCreditOnce).toHaveBeenCalledTimes(2);

    // Delivery 3 (after success): deduplicated cleanly
    const res3 = await POST(makeRequest(evt));
    const json3 = await res3.json();
    expect(res3.status).toBe(200);
    expect(json3).toEqual({ received: true, duplicate: true });
    expect(h.applyCreditOnce).toHaveBeenCalledTimes(2);
  });

  it('overlapping retry while delivery 1 is still in flight awaits the real outcome (never returns premature 200 duplicate if delivery 1 fails)', async () => {
    const { POST } = await import('./route');
    const evt = piSucceededEvent('evt_inflight_overlap_1', 'pi_overlap_1');

    let rejectFirst!: (err: Error) => void;
    h.applyCreditOnce.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const p1 = POST(makeRequest(evt));
    const p2 = POST(makeRequest(evt));
    // Give microtasks a tick so p2 attaches to inFlightEvents
    await new Promise((r) => setTimeout(r, 0));
    rejectFirst(new Error('db write failed mid-flight'));

    await expect(p1).rejects.toThrow(/db write failed mid-flight/);
    await expect(p2).rejects.toThrow(/db write failed mid-flight/);

    // Subsequent retry after both failed must run and grant credits cleanly
    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 1000 });
    const res3 = await POST(makeRequest(evt));
    expect(res3.status).toBe(200);
    expect(await res3.json()).toMatchObject({ received: true, mcp_autorecharge: true });
    expect(h.applyCreditOnce).toHaveBeenCalledTimes(2);
  });

  it('never logs any prefix or substring of live or test Stripe webhook signing secrets', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { POST } = await import('./route');

    h.applyCreditOnce.mockResolvedValueOnce({ applied: true, newBalance: 1000 });
    await POST(makeRequest(piSucceededEvent('evt_nolog_1', 'pi_nolog_1')));

    const allLogs = logSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(allLogs).not.toContain('whsec_LIVE');
    expect(allLogs).not.toContain('whsec_TEST');
    expect(allLogs).not.toContain('starts with');
  });
});
