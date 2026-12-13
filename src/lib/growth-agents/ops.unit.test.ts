/**
 * Growth agents — sender, approval, sweep and live-state against an in-memory queue (review fixes on #3391).
 * Each test here fails on the code merged in #3391 and passes with the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

const sendEmail = vi.fn();
vi.mock('@/lib/send-email', () => {
  class ResendSendError extends Error { constructor(public statusCode: number | null, public resendName: string | null, d: string) { super(d); } }
  class UnapprovedSenderError extends Error {}
  class EmailOutcomeUnknownError extends Error {}
  return { sendEmail: (...a: unknown[]) => sendEmail(...a), ResendSendError, UnapprovedSenderError, EmailOutcomeUnknownError };
});
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: async () => ({ ok: true }) }));

import { ResendSendError, EmailOutcomeUnknownError } from '@/lib/send-email';
import { decide, sendReady, sweep } from './ops';
import { readLiveState } from './live-state';
import { growthAgentStripeHook } from './stripe-hook';

const NOW = new Date('2026-12-13T12:00:00Z');
const DAY = 86_400_000;
const MINDY = 'prod_UI5RXVGKsdywuf';
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

// ── In-memory PostgREST stand-in: only the calls the growth-agents lib makes. ─────────────────────────────────
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

function fakeDb(tables: Tables) {
  let nextId = 1;
  for (const rows of Object.values(tables)) for (const r of rows) nextId = Math.max(nextId, Number(r.id ?? 0) + 1);
  const likeRe = (p: string) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);

  function from(table: string) {
    tables[table] ??= [];
    const preds: ((r: Row) => boolean)[] = [];
    const orders: { col: string; asc: boolean }[] = [];
    let lim = Infinity;
    let range: [number, number] | null = null;
    let mode: 'select' | 'update' | 'insert' = 'select';
    let patch: Row = {};
    let inserted: Row | null = null;
    let wantCount = false;
    const run = () => {
      if (mode === 'insert') return { data: inserted ? { id: inserted.id } : null, error: null };
      const rows = tables[table].filter((r) => preds.every((p) => p(r)));
      if (mode === 'update') {
        rows.forEach((r) => Object.assign(r, patch));
        return { data: null, error: null, count: wantCount ? rows.length : null };
      }
      const out = [...rows].sort((a, z) => {
        for (const { col, asc } of orders) {
          const x = a[col] as string | number, y = z[col] as string | number;
          if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      return { data: (range ? out.slice(range[0], range[1] + 1) : out).slice(0, lim), error: null };
    };
    const b = {
      select() { return b; },
      eq(c: string, v: unknown) { preds.push((r) => r[c] === v); return b; },
      neq(c: string, v: unknown) { preds.push((r) => r[c] !== v); return b; },
      gte(c: string, v: string) { preds.push((r) => String(r[c]) >= v); return b; },
      in(c: string, vs: unknown[]) { preds.push((r) => vs.includes(r[c])); return b; },
      like(c: string, p: string) { preds.push((r) => likeRe(p).test(String(r[c]))); return b; },
      not(c: string, op: string, p: string) { if (op === 'like') preds.push((r) => !likeRe(p).test(String(r[c]))); return b; },
      order(c: string, o: { ascending: boolean }) { orders.push({ col: c, asc: o.ascending }); return b; },
      limit(n: number) { lim = n; return b; },
      range(a: number, z: number) { range = [a, z]; return b; },
      update(p: Row, o?: { count?: string }) { mode = 'update'; patch = p; wantCount = o?.count === 'exact'; return b; },
      insert(row: Row) {
        mode = 'insert';
        inserted = { id: nextId++, status: 'new', attempts: 0, created_at: NOW.toISOString(), updated_at: NOW.toISOString(), ...row };
        tables[table].push(inserted);
        return b;
      },
      async maybeSingle() {
        const r = run();
        return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data };
      },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  }
  async function rpc(name: string, args: { p_email: string }) {
    if (name !== 'growth_agent_can_contact') throw new Error(name);
    // Stand-in for the 72-hour gate: no contact if this person was already emailed.
    return { data: !tables.growth_agent_outreach_log?.some((r) => r.customer_email === args.p_email), error: null };
  }
  return { from, rpc } as unknown as SupabaseClient;
}

function fakeStripe(opts: { subs: Row[]; invoices?: Row[] }) {
  return {
    customers: { retrieve: async (id: string) => ({ id, email: 'dana@example.com', name: 'Dana Example' }) },
    subscriptions: {
      list: async () => ({ data: opts.subs }),
      retrieve: async (id: string) => opts.subs.find((x) => x.id === id) ?? sub(id, 'active', 'prod_other'),
    },
    invoices: { list: async () => ({ data: opts.invoices ?? [] }) },
    billingPortal: { sessions: { create: async () => ({ url: 'https://billing.example/portal' }) } },
  } as unknown as Stripe;
}

const sub = (id: string, status: string, product = MINDY) =>
  ({ id, status, items: { data: [{ price: { product, recurring: { interval: 'month' } } }] } });

const queueRow = (over: Row = {}): Row => ({
  id: 1, workflow: 'recovery', stage: 'dunning_day0', customer_email: 'dana@example.com', stripe_customer: 'cus_1',
  source_event_id: 'evt_1', facts: { first_name: 'Dana', amount_due: '$49.00' },
  draft: 'Subject: Hi {{first_name}}\n\nYour Mindy payment did not go through. Fix it here: {{portal_url}}',
  checker_notes: null, status: 'ready', attempts: 0, created_at: ago(DAY), updated_at: ago(DAY), ...over,
});

const autonomous = () => [{ workflow: 'recovery', mode: 'autonomous', consecutive_failures: 0, approvals: 0, rejections: 0 }];

/** An email call that yields to the event loop first, like a real network call. A string = blocked with that reason. */
function slowSend(result: boolean | Error | string = true) {
  sendEmail.mockImplementation(async (p: { onBlocked?: (r: string) => void }) => {
    await new Promise((r) => setImmediate(r));
    if (result instanceof Error) throw result;
    if (typeof result === 'string') { p.onBlocked?.(result); return false; }
    return result;
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  sendEmail.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('sender claims a row before emailing (P1: no duplicate emails)', () => {
  it('two overlapping sender runs email the customer once', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend(true);

    await Promise.all([sendReady(sb, stripe, 'on'), sendReady(sb, stripe, 'on')]);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tables.growth_agent_queue[0].status).toBe('sent');
    expect(tables.growth_agent_outreach_log).toHaveLength(1);
  });

  it('two overlapping approvals of the same row email once', async () => {
    const tables: Tables = {
      growth_agent_queue: [queueRow({ status: 'awaiting_approval' })],
      growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
    };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend(true);

    const [a, b] = await Promise.all([decide(sb, stripe, 1, true, '', 'on'), decide(sb, stripe, 1, true, '', 'on')]);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(tables.growth_agent_queue[0].status).toBe('sent');
  });

  it('an approval whose pre-send check fails stays retryable', async () => {
    const tables: Tables = {
      growth_agent_queue: [queueRow({ status: 'awaiting_approval' })],
      growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
    };
    const sb = fakeDb(tables);
    const down = fakeStripe({ subs: [] });
    (down as unknown as { subscriptions: { list: () => Promise<never> } }).subscriptions.list = async () => { throw new Error('stripe down'); };
    slowSend(true);

    const first = await decide(sb, down, 1, true, '', 'on');
    expect(first.ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(tables.growth_agent_queue[0].status).toBe('awaiting_approval');

    const second = await decide(sb, fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 1, true, '', 'on');
    expect(second.ok).toBe(true);
    expect(tables.growth_agent_queue[0].status).toBe('sent');
  });

  it('an email call that errors leaves the row in "sending" and is never retried automatically', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend(new Error('socket hang up'));

    const first = await sendReady(sb, stripe, 'on');
    expect(first.errors.join(' ')).toMatch(/send outcome unknown/);
    expect(tables.growth_agent_queue[0].status).toBe('sending');

    sendEmail.mockReset();
    await sendReady(sb, stripe, 'on');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a send held by the daily cap goes back to "ready" for the next run', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend('daily_cap:3/3');
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 'on');
    expect(tables.growth_agent_queue[0].status).toBe('ready');
    expect(tables.growth_agent_outreach_log).toHaveLength(0);
  });
});

describe('amount due comes from the Mindy subscription only (P1: wrong amount)', () => {
  it('ignores a larger open invoice from another product', async () => {
    const stripe = fakeStripe({
      subs: [sub('sub_m', 'past_due'), sub('sub_x', 'past_due', 'prod_other')],
      invoices: [
        { id: 'in_x', amount_due: 50000, currency: 'usd', subscription: 'sub_x' },
        { id: 'in_m', amount_due: 4900, currency: 'usd', parent: { subscription_details: { subscription: 'sub_m' } } },
      ],
    });
    const live = await readLiveState(stripe, 'cus_1');
    expect(live.pastDue).toBe(true);
    expect(live.amountDueCents).toBe(4900);
  });

  it('another product being past due does not make the Mindy customer past due', async () => {
    const stripe = fakeStripe({
      subs: [sub('sub_m', 'active'), sub('sub_x', 'past_due', 'prod_other')],
      invoices: [{ id: 'in_x', amount_due: 50000, currency: 'usd', subscription: 'sub_x' }],
    });
    const live = await readLiveState(stripe, 'cus_1');
    expect(live.pastDue).toBe(false);
    expect(live.amountDueCents).toBeNull();
  });

  it('no Mindy invoice found means unknown, never another product\'s amount', async () => {
    const stripe = fakeStripe({
      subs: [sub('sub_m', 'past_due')],
      invoices: [{ id: 'in_x', amount_due: 50000, currency: 'usd', subscription: 'sub_x' }],
    });
    expect((await readLiveState(stripe, 'cus_1')).amountDueCents).toBeNull();
  });
});

describe('sweep reads every recovery row in its window (P2: stuck on the oldest 100)', () => {
  it('queues day-3 dunning for a customer whose day-0 row is the 150th', async () => {
    const old = Array.from({ length: 149 }, (_, i) => queueRow({
      id: i + 1, stage: 'dunning_day7', status: 'sent', stripe_customer: `cus_old${i}`, customer_email: `old${i}@example.com`,
      source_event_id: `evt_old${i}`, created_at: ago(30 * DAY - i * 60_000),
    }));
    const newest = queueRow({ id: 500, stage: 'dunning_day0', status: 'sent', stripe_customer: 'cus_new', source_event_id: 'evt_new', created_at: ago(4 * DAY) });
    const tables: Tables = { growth_agent_queue: [...old, newest], growth_agent_workflow_state: autonomous() };

    const report = await sweep(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), { inactive: false, now: NOW });

    expect(report.errors).toEqual([]);
    expect(report.queued).toEqual(['dunning_day3 dana@example.com']);
    expect(tables.growth_agent_queue.some((r) => r.source_event_id === 'sweep:dunning_day3:500')).toBe(true);
  });
});

describe('inactivity email re-checks product activity (P2)', () => {
  const inactiveRow = () => queueRow({
    stage: 'inactive_14d', source_event_id: 'sweep:inactive_14d:dana', facts: { first_name: 'Dana' },
    draft: 'Subject: Still there, {{first_name}}?\n\nHere is what is new in Mindy: {{app_url}}',
  });

  it('closes the row when the customer came back after it was queued', async () => {
    const tables: Tables = {
      growth_agent_queue: [inactiveRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
      user_engagement: [{ user_email: 'dana@example.com', event_type: 'login', created_at: ago(60 * 60_000) }],
    };
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'active')] }), 'on');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(tables.growth_agent_queue[0].status).toBe('closed');
  });

  it('still sends when the last activity is older than the row', async () => {
    const tables: Tables = {
      growth_agent_queue: [inactiveRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
      user_engagement: [{ user_email: 'dana@example.com', event_type: 'login', created_at: ago(20 * DAY) }],
    };
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'active')] }), 'on');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tables.growth_agent_queue[0].status).toBe('sent');
  });
});

describe('Reviewer B follow-ups (post-merge review of #3394)', () => {
  const copilot = () => [{ workflow: 'recovery', mode: 'copilot', consecutive_failures: 0, approvals: 0, rejections: 0 }];

  it('an approval made while sending is off goes out once the switch is on (no dead end)', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow({ status: 'awaiting_approval' })], growth_agent_workflow_state: copilot(), growth_agent_outreach_log: [] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend(true);

    const r = await decide(sb, stripe, 1, true, '', undefined);
    expect(r.message).toMatch(/sends on the first sender run after GROWTH_AGENT_SEND/);
    expect(tables.growth_agent_queue[0].status).toBe('approved');

    const off = await sendReady(sb, stripe, undefined);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(off.lines.join(' ')).toMatch(/1 approved email\(s\) waiting/);

    await sendReady(sb, stripe, 'on');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tables.growth_agent_queue[0].status).toBe('sent');
  });

  it('an approved row is held while its workflow is in shadow or paused', async () => {
    for (const mode of ['shadow', 'paused']) {
      const tables: Tables = {
        growth_agent_queue: [queueRow({ status: 'approved' })],
        growth_agent_workflow_state: [{ workflow: 'recovery', mode, consecutive_failures: 0, approvals: 0, rejections: 0 }],
        growth_agent_outreach_log: [],
      };
      slowSend(true);
      await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 'on');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(tables.growth_agent_queue[0].status).toBe('approved');
    }
  });

  it('a suppressed recipient is parked once and never trips the breaker', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow({ stage: 'inactive_14d', source_event_id: 'x' })], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
      user_engagement: [{ user_email: 'dana@example.com', event_type: 'login', created_at: ago(20 * DAY) }] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'active')] });
    slowSend('suppressed:unsubscribe');
    for (let i = 0; i < 3; i++) await sendReady(sb, stripe, 'on');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tables.growth_agent_queue[0].status).toBe('suppressed');
    expect(tables.growth_agent_workflow_state[0]).toMatchObject({ mode: 'autonomous', consecutive_failures: 0 });
  });

  it('a transient guard block (daily cap) retries without tripping the breaker', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend('daily_cap:3/3');
    for (let i = 0; i < 3; i++) await sendReady(sb, stripe, 'on');
    expect(sendEmail).toHaveBeenCalledTimes(3);
    expect(tables.growth_agent_queue[0].status).toBe('ready');
    expect(tables.growth_agent_workflow_state[0]).toMatchObject({ mode: 'autonomous', consecutive_failures: 0 });
  });

  it('a definite provider rejection frees the row; an unknown outcome parks it', async () => {
    const t1: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend(new ResendSendError(429, 'rate_limit_exceeded', 'too many requests'));
    await sendReady(fakeDb(t1), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 'on');
    expect(t1.growth_agent_queue[0].status).toBe('ready');

    const t2: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend(new EmailOutcomeUnknownError('resend 503'));
    await sendReady(fakeDb(t2), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 'on');
    expect(t2.growth_agent_queue[0].status).toBe('sending');
  });

  it('two overlapping runs never send two different rows to the same customer', async () => {
    const tables: Tables = {
      growth_agent_queue: [
        queueRow({ id: 1, stage: 'dunning_day3', source_event_id: 'a' }),
        queueRow({ id: 2, stage: 'dunning_day7', source_event_id: 'b', created_at: ago(DAY - 1000) }),
      ],
      growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [],
    };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    slowSend(true);
    await Promise.all([sendReady(sb, stripe, 'on'), sendReady(sb, stripe, 'on')]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(tables.growth_agent_outreach_log).toHaveLength(1);
  });

  it('a losing decision moves no counter', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow({ status: 'awaiting_approval' })], growth_agent_workflow_state: copilot(), growth_agent_outreach_log: [] };
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    const [a, b] = await Promise.all([decide(sb, stripe, 1, false, 'no', undefined), decide(sb, stripe, 1, false, 'no', undefined)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(tables.growth_agent_workflow_state[0].rejections).toBe(1);
  });

  it('decide finds a row past the first 100 awaiting approval', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => queueRow({ id: i + 1, status: 'awaiting_approval', source_event_id: `e${i}`, customer_email: `c${i}@example.com`, created_at: ago(DAY - i) }));
    const tables: Tables = { growth_agent_queue: rows, growth_agent_workflow_state: copilot(), growth_agent_outreach_log: [] };
    const r = await decide(fakeDb(tables), fakeStripe({ subs: [] }), 150, false, 'no', undefined);
    expect(r.ok).toBe(true);
  });

  it('another product\'s payment or cancellation does not close Mindy recovery rows', async () => {
    vi.stubEnv('GROWTH_AGENT_QUEUE', 'on');
    try {
      const open = () => [queueRow({ status: 'new' })];
      const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due'), sub('sub_x', 'active', 'prod_other')] });

      const t1: Tables = { growth_agent_queue: open() };
      await growthAgentStripeHook({ id: 'evt_p', type: 'invoice.paid', data: { object: { customer: 'cus_1', subscription: 'sub_x' } } } as unknown as Stripe.Event, stripe, fakeDb(t1), NOW);
      expect(t1.growth_agent_queue[0].status).toBe('new');

      const t2: Tables = { growth_agent_queue: open() };
      await growthAgentStripeHook({ id: 'evt_d', type: 'customer.subscription.deleted', data: { object: { ...sub('sub_x', 'canceled', 'prod_other'), customer: 'cus_1' } } } as unknown as Stripe.Event, stripe, fakeDb(t2), NOW);
      expect(t2.growth_agent_queue[0].status).toBe('new');

      const t3: Tables = { growth_agent_queue: open() };
      await growthAgentStripeHook({ id: 'evt_m', type: 'invoice.paid', data: { object: { customer: 'cus_1', parent: { subscription_details: { subscription: 'sub_m' } } } } } as unknown as Stripe.Event, stripe, fakeDb(t3), NOW);
      expect(t3.growth_agent_queue[0].status).toBe('closed');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
