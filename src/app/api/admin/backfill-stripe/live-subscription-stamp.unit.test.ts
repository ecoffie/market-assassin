/**
 * An active or trialing Stripe subscription stamps briefings_access = 'subscription', expiring at the end of its
 * period, whatever the plan's price (Eric, 2026-12-26). Drives the real classify writer
 * (GET /api/admin/backfill-stripe?mode=classify) and reads the customer_classifications row it upserts.
 *
 * On main, a $149/month or $2,490/year plan matched no price band and was written as 'none', so
 * resolveBriefingAudience dropped the customer from the Friday send. The old $49/month plan still earns it; a
 * canceled subscription still earns nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  customers: [] as Array<{ id: string; email: string }>,
  customersPage2Error: null as string | null,
  serverMaxRows: null as number | null,
  ignoreCursorGt: false,
  customerPageFetches: 0,
  chargesByCustomer: new Map<string, { data: unknown[] | null; error: { message: string } | null }>(),
  subsByCustomer: new Map<string, { data: unknown[] | null; error: { message: string } | null }>(),
  upsertedRows: [] as Array<Record<string, unknown>>,
  stripeCustomerUpsertError: null as string | null,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      let customerIdFilter: string | null = null;
      let limitVal: number | null = null;
      let gtId: string | null = null;

      const execSelect = () => {
        if (limitVal === 1) return { data: [], error: null };
        if (table === 'stripe_customers') {
          state.customerPageFetches++;
          const sorted = [...state.customers].sort((a, b) => a.id.localeCompare(b.id));
          if (gtId !== null && state.customersPage2Error) {
            return { data: null, error: { message: state.customersPage2Error } };
          }
          const filtered = gtId !== null && !state.ignoreCursorGt ? sorted.filter((c) => c.id > gtId!) : sorted;
          const requestedCap = limitVal ?? 1000;
          const cap = state.serverMaxRows !== null ? Math.min(requestedCap, state.serverMaxRows) : requestedCap;
          return { data: filtered.slice(0, cap), error: null };
        }
        if (table === 'stripe_charges') {
          return (
            state.chargesByCustomer.get(customerIdFilter ?? '') ?? {
              data: [],
              error: null,
            }
          );
        }
        if (table === 'stripe_subscriptions') {
          return (
            state.subsByCustomer.get(customerIdFilter ?? '') ?? {
              data: [],
              error: null,
            }
          );
        }
        return { data: [], error: null };
      };

      const q = {
        select: () => q,
        eq: (col: string, val: unknown) => {
          if (col === 'customer_id' && typeof val === 'string') customerIdFilter = val;
          return q;
        },
        gt: (col: string, val: string) => {
          if (col === 'id') gtId = val;
          return q;
        },
        not: () => q,
        order: () => q,
        limit: (n: number) => {
          limitVal = n;
          return q;
        },
        upsert: async (row: Record<string, unknown>) => {
          if (table === 'stripe_customers' && state.stripeCustomerUpsertError) {
            return { error: { message: state.stripeCustomerUpsertError } };
          }
          if (table === 'customer_classifications') {
            state.upsertedRows.push(row);
          }
          return { error: null };
        },
        then: (resolve: (v: unknown) => void) => resolve(execSelect()),
      };
      return q;
    },
  }),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    customers: {
      list: vi.fn(async () => ({
        data: state.stripeCustomerUpsertError
          ? [{ id: 'cus_err', email: 'err@example.com', name: 'Err', created: 1736899200, livemode: true, deleted: false, metadata: {} }]
          : [],
        has_more: false,
      })),
    },
    charges: { list: vi.fn(async () => ({ data: [], has_more: false })) },
    subscriptions: { list: vi.fn(async () => ({ data: [], has_more: false })) },
  }),
}));

import { GET } from './route';

function classifyReq() {
  return new Request('https://internal.local/api/admin/backfill-stripe?mode=classify&password=test-admin-pw');
}

const PERIOD_END_MONTH = '2027-01-26T00:00:00.000Z';
const PERIOD_END_YEAR = '2027-12-01T00:00:00.000Z';

function customer(email: string, amount: number, interval: 'month' | 'year', status: string, periodEnd: string) {
  const id = `cus_${email.split('@')[0]}`;
  state.customers.push({ id, email });
  state.chargesByCustomer.set(id, {
    data: [{ status: 'succeeded', amount, amount_refunded: 0, livemode: true, description: 'Subscription creation', invoice_id: `in_${id}`, created_at: '2026-11-26T00:00:00Z' }],
    error: null,
  });
  state.subsByCustomer.set(id, {
    data: [{ status, plan_amount: amount, plan_interval: interval, current_period_end: periodEnd, livemode: true }],
    error: null,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  state.customers = [];
  state.customersPage2Error = null;
  state.serverMaxRows = null;
  state.ignoreCursorGt = false;
  state.customerPageFetches = 0;
  state.stripeCustomerUpsertError = null;
  state.chargesByCustomer = new Map();
  state.subsByCustomer = new Map();
  state.upsertedRows = [];
  vi.stubEnv('ADMIN_PASSWORD', 'test-admin-pw');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function stampFor(email: string) {
  const res = await GET(classifyReq());
  expect(res.status).toBe(200);
  const row = state.upsertedRows.find((r) => r.email === email);
  expect(row, `no classification row written for ${email}`).toBeTruthy();
  return { access: row!.briefings_access, expiry: row!.briefings_expiry };
}

describe('backfill-stripe classify: a live subscription stamps briefings_access = subscription', () => {
  it('a $149/month active plan: subscription, expiring at the end of the period', async () => {
    customer('monthly149@example.com', 14900, 'month', 'active', PERIOD_END_MONTH);
    expect(await stampFor('monthly149@example.com')).toEqual({ access: 'subscription', expiry: PERIOD_END_MONTH });
  });

  it('a $2,490/year active plan: subscription, expiring at the end of the period', async () => {
    customer('annual2490@example.com', 249000, 'year', 'active', PERIOD_END_YEAR);
    expect(await stampFor('annual2490@example.com')).toEqual({ access: 'subscription', expiry: PERIOD_END_YEAR });
  });

  it('a trialing $249/month plan: subscription', async () => {
    customer('trial249@example.com', 24900, 'month', 'trialing', PERIOD_END_MONTH);
    expect((await stampFor('trial249@example.com')).access).toBe('subscription');
  });

  it('the old $49/month plan still earns subscription', async () => {
    customer('old49@example.com', 4900, 'month', 'active', PERIOD_END_MONTH);
    expect((await stampFor('old49@example.com')).access).toBe('subscription');
  });

  it('a canceled $149/month plan earns nothing', async () => {
    customer('canceled149@example.com', 14900, 'month', 'canceled', PERIOD_END_MONTH);
    expect((await stampFor('canceled149@example.com')).access).toBe('none');
  });
});
