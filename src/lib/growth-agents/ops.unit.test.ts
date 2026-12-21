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
import { decide, queueFreeTrialNudges, sendReady, sweep } from './ops';
import { readLiveState } from './live-state';
import { growthAgentStripeHook } from './stripe-hook';

const NOW = new Date('2026-12-13T12:00:00Z');
const DAY = 86_400_000;
const MINDY = 'prod_UI5RXVGKsdywuf';
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

// ── In-memory PostgREST stand-in: only the calls the growth-agents lib makes. ─────────────────────────────────
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const rpcEmails: string[] = [];

function fakeDb(tables: Tables) {
  let nextId = 1;
  for (const rows of Object.values(tables)) for (const r of rows) nextId = Math.max(nextId, Number(r.id ?? 0) + 1);
  const likeRe = (p: string) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`);

  // PostgREST JSON paths ('metadata->>action') resolve into the jsonb column, as the real DB does.
  const val = (r: Row, c: string): unknown => {
    const [col, key] = c.split('->>');
    if (key === undefined) return r[c];
    const v = (r[col] as Record<string, unknown> | null | undefined)?.[key];
    return v === undefined || v === null ? null : String(v);
  };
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
      eq(c: string, v: unknown) { preds.push((r) => val(r, c) === v); return b; },
      neq(c: string, v: unknown) { preds.push((r) => r[c] !== v); return b; },
      gt(c: string, v: number) { preds.push((r) => Number(r[c]) > v); return b; },
      gte(c: string, v: string) { preds.push((r) => String(r[c]) >= v); return b; },
      in(c: string, vs: unknown[]) { preds.push((r) => vs.includes(val(r, c))); return b; },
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
    rpcEmails.push(args.p_email);
    if (name !== 'growth_agent_can_contact') throw new Error(name);
    // Stand-in for the 72-hour gate: no contact if this person was already emailed.
    return { data: !tables.growth_agent_outreach_log?.some((r) => r.customer_email === args.p_email), error: null };
  }
  return { from, rpc } as unknown as SupabaseClient;
}

/** Stripe list pages: `starting_after` walks them; has_more is true on every page but the last. */
const paged = (pages: Row[][]) => async (p: { starting_after?: string } = {}) => {
  const i = p.starting_after ? pages.findIndex((pg) => pg.some((r) => r.id === p.starting_after)) + 1 : 0;
  return { data: pages[i] ?? [], has_more: i < pages.length - 1 };
};

function fakeStripe(opts: { subs: Row[]; invoices?: Row[]; subPages?: Row[][]; invoicePages?: Row[][]; emailOf?: (id: string) => string | null; portal?: () => void }) {
  return {
    customers: { retrieve: async (id: string) => ({ id, email: opts.emailOf ? opts.emailOf(id) : 'dana@example.com', name: 'Dana Example' }) },
    subscriptions: {
      list: paged(opts.subPages ?? [opts.subs]),
      retrieve: async (id: string) => opts.subs.find((x) => x.id === id) ?? sub(id, 'active', 'prod_other'),
    },
    invoices: { list: paged(opts.invoicePages ?? [opts.invoices ?? []]) },
    billingPortal: { sessions: { create: async () => { opts.portal?.(); return { url: 'https://billing.example/portal' }; } } },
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
  rpcEmails.length = 0;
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

describe('Reviewer B round 2 (open findings on #3394, fixed on top of #3404)', () => {
  const amountDraft = 'Subject: Hi {{first_name}}\n\nYour Mindy payment of {{amount_due}} did not go through: {{portal_url}}';

  it('P1-a: a past-due Mindy subscription on the second page of subscriptions is still past due', async () => {
    const stripe = fakeStripe({ subs: [], subPages: [[sub('sub_x', 'active', 'prod_other')], [sub('sub_m', 'past_due')]] });
    expect((await readLiveState(stripe, 'cus_1')).pastDue).toBe(true);
  });

  it('P1-a: the Mindy invoice on the second page of open invoices sets the amount', async () => {
    const stripe = fakeStripe({
      subs: [sub('sub_m', 'past_due')],
      invoicePages: [[{ id: 'in_x', amount_due: 50000, currency: 'usd', subscription: 'sub_x' }], [{ id: 'in_m', amount_due: 4900, currency: 'usd', subscription: 'sub_m' }]],
    });
    expect((await readLiveState(stripe, 'cus_1')).amountDueCents).toBe(4900);
  });

  it('P1-a: an unknown live amount never falls back to the stored figure', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow({ draft: amountDraft })], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')], invoices: [] }), 'on');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(tables.growth_agent_queue[0].status).toBe('blocked');
  });

  it('P1-a: the plan is the Mindy app line, never an add-on listed first', async () => {
    vi.stubEnv('GROWTH_AGENT_QUEUE', 'on');
    try {
      const tables: Tables = { growth_agent_queue: [] };
      const invoice = {
        customer: 'cus_1', customer_email: 'dana@example.com', subscription: 'sub_m', amount_due: 4900, currency: 'usd',
        lines: { data: [
          { description: '1 × Extra credits', price: { id: 'price_addon', product: 'prod_addon' } },
          { description: '1 × Mindy Pro', price: { id: 'price_pro', product: MINDY } },
        ] },
      };
      await growthAgentStripeHook({ id: 'evt_f', type: 'invoice.payment_failed', data: { object: invoice } } as unknown as Stripe.Event,
        fakeStripe({ subs: [sub('sub_m', 'past_due')] }), fakeDb(tables), NOW);
      expect((tables.growth_agent_queue[0].facts as Row).plan).toBe('Mindy Pro');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('P1-b: a changed Stripe customer email parks the row before any portal link is made', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    const portal = vi.fn();
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')], emailOf: () => 'new-owner@example.com', portal }), 'on');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(portal).not.toHaveBeenCalled();
    expect(tables.growth_agent_queue[0]).toMatchObject({ status: 'blocked', checker_notes: expect.stringMatching(/^recipient_mismatch/) });
  });

  it('P1-c: an approval while the workflow is shadow or paused is recorded but never sent', async () => {
    for (const mode of ['shadow', 'paused']) {
      sendEmail.mockReset();
      const tables: Tables = {
        growth_agent_queue: [queueRow({ status: 'awaiting_approval' })],
        growth_agent_workflow_state: [{ workflow: 'recovery', mode, consecutive_failures: 0, approvals: 0, rejections: 0 }],
        growth_agent_outreach_log: [],
      };
      slowSend(true);
      const r = await decide(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 1, true, '', 'on', 'eric@example.com');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(r.message).toMatch(/NOT sent/);
      expect(tables.growth_agent_queue[0]).toMatchObject({ status: 'approved', checker_notes: expect.stringContaining('eric@example.com') });
    }
  });

  it('P1-d: the contact gate reads and the outreach log writes the trimmed lower-case email', async () => {
    const tables: Tables = { growth_agent_queue: [queueRow({ customer_email: ' Dana@Example.com ' })], growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')] }), 'on');
    expect(rpcEmails).toEqual(['dana@example.com']);
    expect(tables.growth_agent_outreach_log[0].customer_email).toBe('dana@example.com');
  });

  it('P2-e: a row held by the 72-hour gate waits for a later run instead of being parked', async () => {
    const tables: Tables = {
      growth_agent_queue: [queueRow()], growth_agent_workflow_state: autonomous(),
      growth_agent_outreach_log: [{ id: 9, customer_email: 'dana@example.com', sent_at: ago(DAY) }],
    };
    slowSend(true);
    const sb = fakeDb(tables);
    const stripe = fakeStripe({ subs: [sub('sub_m', 'past_due')] });
    await sendReady(sb, stripe, 'on');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(tables.growth_agent_queue[0].status).toBe('ready');
    tables.growth_agent_outreach_log.length = 0; // the cooldown passed
    await sendReady(sb, stripe, 'on');
    expect(tables.growth_agent_queue[0].status).toBe('sent');
  });

  it('P2-g: every ready row is considered, not just the oldest 20', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => queueRow({ id: i + 1, source_event_id: `e${i}`, customer_email: `c${i}@example.com`, stripe_customer: `cus_${i}` }));
    const tables: Tables = { growth_agent_queue: rows, growth_agent_workflow_state: autonomous(), growth_agent_outreach_log: [] };
    slowSend(true);
    await sendReady(fakeDb(tables), fakeStripe({ subs: [sub('sub_m', 'past_due')], emailOf: (id) => `c${id.slice(4)}@example.com` }), 'on');
    expect(sendEmail).toHaveBeenCalledTimes(25);
  });

  it('P2-h: a long-tenured customer who cancelled this month counts as churn; queue counts are not capped', async () => {
    const { collectScorecard } = await import('./metrics');
    const nowS = Math.floor(NOW.getTime() / 1000);
    const ended = { ...sub('sub_old', 'canceled'), created: nowS - 2 * 365 * 86_400, ended_at: nowS - 5 * 86_400, cancellation_details: { reason: 'payment_failed' } };
    const iter = (rows: Row[]) => ({ async *[Symbol.asyncIterator]() { for (const r of rows) yield r; } });
    const stripe = {
      subscriptions: { list: (p: { status: string; created?: { gte: number } }) => iter(p.status === 'canceled' ? [ended].filter((x) => !p.created || x.created >= p.created.gte) : []) },
      events: { list: (p: { type: string }) => iter(p.type === 'customer.subscription.deleted' ? [{ id: 'evt_1', created: nowS - 5 * 86_400, data: { object: ended } }] : []) },
    } as unknown as Stripe;
    // PostgREST returns at most 1,000 rows per request.
    const rows = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, workflow: 'recovery', status: 'sent', created_at: ago(DAY) }));
    const capped = fakeDb({ growth_agent_queue: rows, growth_agent_workflow_state: [] });
    const sb = { from: (t: string) => {
      const q = capped.from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      const then = q.then as (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise<unknown>;
      q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => then((v: unknown) => {
        const r = v as { data: unknown };
        return res(Array.isArray(r.data) ? { ...r, data: r.data.slice(0, 1000) } : r);
      }, rej);
      return q;
    } } as unknown as SupabaseClient;
    const card = await collectScorecard(stripe, sb, NOW);
    expect(card.canceled_last_30d).toBe(1);
    expect(card.workflows_last_7d).toEqual({ recovery: { sent: 1500 } });
  });
});

describe('free-to-trial nudge trigger (expansion: 3 solicitations viewed)', () => {
  // A user_engagement row in the REAL emitter shape: event_type 'tool_use', the view token in metadata.action
  // (opportunity-map __track('tool_use','listing_open',{notice_id}) / AlertsPanel trackAlertEvent('tool_use', …,
  // 'open_details') with opportunity_id).
  const view = (email: string, action: string, noticeId: string, minsAgo = 60) => ({
    user_email: email, event_type: 'tool_use', created_at: ago(minsAgo * 60_000),
    metadata: action === 'open_details'
      ? { action, opportunity_id: noticeId, title: 'Example notice', agency: 'Example Agency' }
      : { action, notice_id: noticeId, surface: 'opportunity_map' },
  });

  it('queues a nudge for a free user who viewed 3 distinct solicitations', async () => {
    const tables: Tables = {
      user_engagement: [
        view('free@example.com', 'listing_open', 'N1', 120),
        view('free@example.com', 'open_details', 'N2', 90),
        view('free@example.com', 'listing_open', 'N3', 30),
      ],
      growth_agent_queue: [],
    };
    const sb = fakeDb(tables);
    const report = await queueFreeTrialNudges(sb, [{ email: 'free@example.com', stripeCustomer: 'cus_free' }], NOW);

    expect(report.queued).toEqual(['free_to_trial_3viewed free@example.com']);
    expect(report.skippedUnknown).toBe(0);
    expect(report.skippedNoCustomer).toBe(0);
    const row = tables.growth_agent_queue[0] as Row;
    expect(row.workflow).toBe('expansion');
    expect(row.stage).toBe('free_to_trial_3viewed');
    expect(row.stripe_customer).toBe('cus_free');
    expect(row.status).toBe('new');
    expect((row.facts as { viewed_solicitations: number }).viewed_solicitations).toBe(3);
    expect(row.source_event_id).toBe('free_to_trial_3viewed:free@example.com:2026-12');
  });

  it('does NOT nudge a user who viewed only 2 distinct solicitations', async () => {
    const tables: Tables = {
      user_engagement: [
        view('low@example.com', 'listing_open', 'N1', 120),
        view('low@example.com', 'listing_open', 'N1', 90), // repeat, still 1
        view('low@example.com', 'open_details', 'N2', 30),
      ],
      growth_agent_queue: [],
    };
    const report = await queueFreeTrialNudges(fakeDb(tables), [{ email: 'low@example.com', stripeCustomer: 'cus_low' }], NOW);
    expect(report.queued).toEqual([]);
    expect(tables.growth_agent_queue).toHaveLength(0);
  });

  it('skips a candidate with no Stripe customer (the sender cannot reach them)', async () => {
    const tables: Tables = {
      user_engagement: [view('nostripe@example.com', 'listing_open', 'N1'), view('nostripe@example.com', 'open_details', 'N2'), view('nostripe@example.com', 'listing_open', 'N3')],
      growth_agent_queue: [],
    };
    const report = await queueFreeTrialNudges(fakeDb(tables), [{ email: 'nostripe@example.com', stripeCustomer: null }], NOW);
    expect(report.queued).toEqual([]);
    expect(report.skippedNoCustomer).toBe(1);
    expect(tables.growth_agent_queue).toHaveLength(0);
  });

  it('never nudges on an unknown engagement read (a duplicate insert is treated as already-queued)', async () => {
    // Force the user_engagement read to error: a db whose from() throws on that table.
    const sb = {
      from: (t: string) => {
        if (t === 'user_engagement') throw new Error('read failed');
        return (fakeDb({ growth_agent_queue: [] }) as unknown as SupabaseClient).from(t);
      },
    } as unknown as SupabaseClient;
    const report = await queueFreeTrialNudges(sb, [{ email: 'err@example.com', stripeCustomer: 'cus_err' }], NOW);
    expect(report.queued).toEqual([]);
    expect(report.skippedUnknown).toBe(1);
  });

  it('is idempotent within a month: both runs use the same source_event_id (the real DB unique constraint dedupes)', async () => {
    const tables: Tables = {
      user_engagement: [view('idem@example.com', 'listing_open', 'N1'), view('idem@example.com', 'open_details', 'N2'), view('idem@example.com', 'listing_open', 'N3')],
      growth_agent_queue: [],
    };
    const sb = fakeDb(tables);
    await queueFreeTrialNudges(sb, [{ email: 'idem@example.com', stripeCustomer: 'cus_idem' }], NOW);
    expect(tables.growth_agent_queue).toHaveLength(1);
    // A second run produces the SAME source_event_id for this month — the real DB's unique constraint
    // (and uq_growth_agent_queue_open_stage) makes the second insert a no-op (inserted:false, 23505).
    await queueFreeTrialNudges(sb, [{ email: 'idem@example.com', stripeCustomer: 'cus_idem' }], NOW);
    const ids = tables.growth_agent_queue.map((r) => r.source_event_id);
    expect(ids).toEqual(['free_to_trial_3viewed:idem@example.com:2026-12', 'free_to_trial_3viewed:idem@example.com:2026-12']);
    // A new month would mint a new id, letting a still-free user be re-nudged after a prior row closed.
    const nextMonth = new Date('2027-01-15T12:00:00Z');
    await queueFreeTrialNudges(sb, [{ email: 'idem@example.com', stripeCustomer: 'cus_idem' }], nextMonth);
    const janRow = tables.growth_agent_queue.find((r) => String(r.source_event_id).includes('2027-01'));
    expect(janRow?.source_event_id).toBe('free_to_trial_3viewed:idem@example.com:2027-01');
  });

  it('counts only view actions: other tool_use events carrying a notice id (map_search, save) do not count', async () => {
    const tables: Tables = {
      user_engagement: [
        view('mix@example.com', 'listing_open', 'N1'),
        view('mix@example.com', 'open_details', 'N2'),
        { user_email: 'mix@example.com', event_type: 'tool_use', created_at: ago(30_000), metadata: { action: 'save_to_pipeline', notice_id: 'N3' } },
        { user_email: 'mix@example.com', event_type: 'tool_use', created_at: ago(20_000), metadata: { action: 'map_search', notice_id: 'N4' } },
      ],
      growth_agent_queue: [],
    };
    const report = await queueFreeTrialNudges(fakeDb(tables), [{ email: 'mix@example.com', stripeCustomer: 'cus_mix' }], NOW);
    expect(report.queued).toEqual([]);
  });

  it('reads notice_id under any emitter key (noticeId / opportunity_id), not just notice_id', async () => {
    const tables: Tables = {
      user_engagement: [
        { user_email: 'k@example.com', event_type: 'tool_use', created_at: ago(60_000), metadata: { action: 'listing_open', noticeId: 'N1' } },
        { user_email: 'k@example.com', event_type: 'tool_use', created_at: ago(50_000), metadata: { action: 'open_details', opportunity_id: 'N2' } },
        { user_email: 'k@example.com', event_type: 'tool_use', created_at: ago(40_000), metadata: { action: 'listing_open', notice_id: 'N3' } },
      ],
      growth_agent_queue: [],
    };
    const report = await queueFreeTrialNudges(fakeDb(tables), [{ email: 'k@example.com', stripeCustomer: 'cus_k' }], NOW);
    expect(report.queued).toEqual(['free_to_trial_3viewed k@example.com']);
  });
});

describe('expansion offer live savings in prepare() (PR #3523 post-merge findings)', () => {
  const iter = (rows: Row[]) => ({ async *[Symbol.asyncIterator]() { for (const r of rows) yield r; } });
  const annualDraft = 'Subject: Save {{savings}} on annual, {{first_name}}\n\nSwitch to annual and save {{savings}}: {{portal_url}}';
  const expansionState = () => [{ workflow: 'expansion', mode: 'autonomous', consecutive_failures: 0, approvals: 0, rejections: 0 }];
  const annualRow = () => queueRow({
    workflow: 'expansion', stage: 'annual_offer', source_event_id: 'expansion:annual_offer:dana',
    facts: { first_name: 'Dana', offer: 'annual_plan', plan: 'Mindy Pro Monthly' },
    draft: annualDraft,
  });
  const stripeWith = (appSub: Row, annualPriceAmount = 149000) => ({
    ...fakeStripe({ subs: [appSub] }),
    prices: {
      list: () => iter([{
        id: 'price_pro_yr', currency: 'usd', unit_amount: annualPriceAmount,
        recurring: { interval: 'year', interval_count: 1 },
      }]),
    },
  } as unknown as Stripe);

  it('computes real live savings from monthly*12 minus live annual (does not assume $149/mo)', async () => {
    const tables: Tables = {
      growth_agent_queue: [annualRow()],
      growth_agent_workflow_state: expansionState(),
      growth_agent_outreach_log: [],
    };
    const monthly199 = {
      id: 'sub_m', status: 'active', cancel_at_period_end: false,
      items: { data: [{ quantity: 1, price: { id: 'price_pro_199', product: MINDY, unit_amount: 19900, recurring: { interval: 'month', interval_count: 1 } } }] },
    };
    slowSend(true);
    await sendReady(fakeDb(tables), stripeWith(monthly199), 'on');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0][0] as { subject: string; text: string };
    // $199 * 12 - $1,490 = $898.00
    expect(call.subject).toContain('$898.00');
    expect(call.text).toContain('$898.00');
  });

  it('refuses to send fake savings for quarterly (interval_count !== 1) or multi-seat (quantity !== 1) subs', async () => {
    const quarterly = {
      id: 'sub_q', status: 'active', cancel_at_period_end: false,
      items: { data: [{ quantity: 1, price: { id: 'price_pro_qtr', product: MINDY, unit_amount: 44700, recurring: { interval: 'month', interval_count: 3 } } }] },
    };
    const multiSeat = {
      id: 'sub_qty', status: 'active', cancel_at_period_end: false,
      items: { data: [{ quantity: 2, price: { id: 'price_pro_mo', product: MINDY, unit_amount: 14900, recurring: { interval: 'month', interval_count: 1 } } }] },
    };
    for (const s of [quarterly, multiSeat]) {
      sendEmail.mockReset();
      const tables: Tables = {
        growth_agent_queue: [annualRow()],
        growth_agent_workflow_state: expansionState(),
        growth_agent_outreach_log: [],
      };
      slowSend(true);
      await sendReady(fakeDb(tables), stripeWith(s), 'on');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(['closed', 'blocked']).toContain(tables.growth_agent_queue[0].status);
    }
  });

  it('closes an expansion row when live Stripe shows a seat-based Team plan or cancel_at_period_end', async () => {
    const { TEAM_SEAT_MONTHLY_PRICE_IDS } = await import('@/lib/billing/team-seat-plans');
    const seatTeam = {
      id: 'sub_team', status: 'active', cancel_at_period_end: false,
      items: { data: [{ quantity: 1, price: { id: TEAM_SEAT_MONTHLY_PRICE_IDS[2], product: MINDY, unit_amount: 24900, recurring: { interval: 'month', interval_count: 1 } } }] },
    };
    const canceling = {
      id: 'sub_cancel', status: 'active', cancel_at_period_end: true,
      items: { data: [{ quantity: 1, price: { id: 'price_pro_mo', product: MINDY, unit_amount: 14900, recurring: { interval: 'month', interval_count: 1 } } }] },
    };
    for (const s of [seatTeam, canceling]) {
      sendEmail.mockReset();
      const tables: Tables = {
        growth_agent_queue: [annualRow()],
        growth_agent_workflow_state: expansionState(),
        growth_agent_outreach_log: [],
      };
      slowSend(true);
      await sendReady(fakeDb(tables), stripeWith(s), 'on');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(tables.growth_agent_queue[0].status).toBe('closed');
    }
  });
});
