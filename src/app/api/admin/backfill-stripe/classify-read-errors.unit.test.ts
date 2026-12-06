/**
 * Unknown-is-never-zero regression tests for computeAllClassifications() in
 * /api/admin/backfill-stripe?mode=classify and ?mode=backfill&type=all.
 *
 * Regressions guarded:
 * 1. Swallowing Supabase read errors or null data on stripe_charges / stripe_subscriptions and
 *    overwriting a paying customer's customer_classifications row with $0 / briefings_access='none'.
 * 2. Duplicate Stripe customer IDs sharing an email where an empty duplicate ID overwrites a paid ID
 *    (or overwrites after the paid ID's read failed).
 * 3. Running classification in mode=backfill&type=all after upstream mirror backfill errors.
 * 4. PostgREST 1,000-row silent truncation and offset drift on stripe_customers.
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

function classifyReq(query = 'mode=classify') {
  return new Request(`https://internal.local/api/admin/backfill-stripe?${query}&password=test-admin-pw`);
}

beforeEach(() => {
  state.customers = [
    { id: 'cus_paid', email: 'paid@example.com' },
    { id: 'cus_healthy', email: 'healthy@example.com' },
  ];
  state.customersPage2Error = null;
  state.serverMaxRows = null;
  state.ignoreCursorGt = false;
  state.customerPageFetches = 0;
  state.stripeCustomerUpsertError = null;
  state.chargesByCustomer = new Map([
    [
      'cus_healthy',
      {
        data: [
          {
            status: 'succeeded',
            amount: 9900,
            amount_refunded: 0,
            description: 'Pro Subscription',
            created_at: '2025-01-15T00:00:00Z',
          },
        ],
        error: null,
      },
    ],
  ]);
  state.subsByCustomer = new Map([
    [
      'cus_healthy',
      {
        data: [{ status: 'active', plan_name: 'Pro Monthly', unit_amount: 9900 }],
        error: null,
      },
    ],
  ]);
  state.upsertedRows = [];
  vi.stubEnv('ADMIN_PASSWORD', 'test-admin-pw');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('computeAllClassifications read-error safety (unknown is never zero)', () => {
  it('preserves existing classification when stripe_charges read fails (never overwrites with $0 / briefings_access: none)', async () => {
    state.chargesByCustomer.set('cus_paid', { data: null, error: { message: 'connection timeout' } });
    state.subsByCustomer.set('cus_paid', { data: [], error: null });

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(json.stats.classifications.errors).toBe(1);
    expect(json.stats.classifications.inserted).toBe(1);
    expect(state.upsertedRows.map((r) => r.email)).toEqual(['healthy@example.com']);
  });

  it('preserves existing classification when stripe_subscriptions read fails or returns null data', async () => {
    // Explicit error on subscriptions
    state.chargesByCustomer.set('cus_paid', { data: [], error: null });
    state.subsByCustomer.set('cus_paid', { data: null, error: { message: 'statement timeout' } });
    const res1 = await GET(classifyReq());
    const json1 = await res1.json();
    expect(json1.success).toBe(false);
    expect(json1.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows.map((r) => r.email)).toEqual(['healthy@example.com']);

    // Null subscriptions data without error object (charges succeeds with [])
    state.upsertedRows = [];
    state.subsByCustomer.set('cus_paid', { data: null, error: null });
    const res2 = await GET(classifyReq());
    const json2 = await res2.json();
    expect(json2.success).toBe(false);
    expect(json2.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows.map((r) => r.email)).toEqual(['healthy@example.com']);
  });

  it('never lets a duplicate empty Stripe customer ID overwrite a paid email when the paid ID read fails', async () => {
    state.customers = [
      { id: 'cus_paid_a', email: 'dup@example.com' },
      { id: 'cus_empty_b', email: 'DUP@example.com' },
    ];
    state.chargesByCustomer.set('cus_paid_a', { data: null, error: { message: 'timeout' } });
    state.chargesByCustomer.set('cus_empty_b', { data: [], error: null });
    state.subsByCustomer.set('cus_empty_b', { data: [], error: null });

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(json.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows).toHaveLength(0);
  });

  it('skips classification in mode=backfill&type=all when upstream mirror backfill had errors', async () => {
    state.stripeCustomerUpsertError = 'stripe_customers write failed';
    const res = await GET(classifyReq('mode=backfill&type=all'));
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(state.upsertedRows).toHaveLength(0);
    expect(json.errors.some((e: string) => /Classification skipped/i.test(e))).toBe(true);
  });

  it('keyset-paginates stripe_customers beyond 1,000 rows and writes zero rows if page 2 fails', async () => {
    state.customers = Array.from({ length: 1005 }, (_, i) => ({
      id: `cus_${String(i).padStart(4, '0')}`,
      email: `user${i}@example.com`,
    }));
    state.chargesByCustomer.clear();
    state.subsByCustomer.clear();

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(state.upsertedRows).toHaveLength(1005);

    // Page 2 failure must abort before any upserts and surface as an error
    state.upsertedRows = [];
    state.customersPage2Error = 'db blip on page 2';
    const res2 = await GET(classifyReq());
    const json2 = await res2.json();
    expect(json2.success).toBe(false);
    expect(json2.stats.classifications.errors).toBeGreaterThanOrEqual(1);
    expect(state.upsertedRows).toHaveLength(0);
  });

  it('prefers an active Pro Member ($52) sub on a later duplicate customer ID over a canceled one on an earlier ID', async () => {
    state.customers = [
      { id: 'cus_a_earlier', email: 'pro-dup@example.com' },
      { id: 'cus_b_later', email: 'PRO-DUP@example.com' },
    ];
    state.chargesByCustomer.clear();
    state.subsByCustomer = new Map([
      ['cus_a_earlier', { data: [{ status: 'canceled', plan_amount: 5200, plan_interval: 'month' }], error: null }],
      ['cus_b_later', { data: [{ status: 'active', plan_amount: 5200, plan_interval: 'month' }], error: null }],
    ]);

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(state.upsertedRows).toHaveLength(1);
    expect(state.upsertedRows[0]).toMatchObject({
      email: 'pro-dup@example.com',
      customer_id: 'cus_b_later',
      classification: 'pro_member_active',
      briefings_access: 'subscription',
      subscription_type: 'pro_member',
      has_active_subscription: true,
    });
  });

  it('prefers an active MI ($49) sub on a later duplicate customer ID over a canceled MI or canceled Pro Member sub on an earlier ID', async () => {
    state.customers = [
      { id: 'cus_a_mi_old', email: 'mi-dup@example.com' },
      { id: 'cus_b_mi_live', email: 'mi-dup@example.com' },
      { id: 'cus_c_pro_old', email: 'cross-dup@example.com' },
      { id: 'cus_d_mi_live', email: 'cross-dup@example.com' },
    ];
    state.chargesByCustomer.clear();
    state.subsByCustomer = new Map([
      ['cus_a_mi_old', { data: [{ status: 'canceled', plan_amount: 4900, plan_interval: 'month' }], error: null }],
      ['cus_b_mi_live', { data: [{ status: 'trialing', plan_amount: 4900, plan_interval: 'month' }], error: null }],
      ['cus_c_pro_old', { data: [{ status: 'canceled', plan_amount: 5200, plan_interval: 'month' }], error: null }],
      ['cus_d_mi_live', { data: [{ status: 'active', plan_amount: 4900, plan_interval: 'month' }], error: null }],
    ]);

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(state.upsertedRows).toHaveLength(2);
    const miRow = state.upsertedRows.find((r) => r.email === 'mi-dup@example.com');
    const crossRow = state.upsertedRows.find((r) => r.email === 'cross-dup@example.com');
    expect(miRow).toMatchObject({
      customer_id: 'cus_b_mi_live',
      classification: 'mi_subscription',
      briefings_access: 'subscription',
      subscription_type: 'mi',
      has_active_subscription: true,
    });
    expect(crossRow).toMatchObject({
      customer_id: 'cus_d_mi_live',
      classification: 'mi_subscription',
      briefings_access: 'subscription',
      subscription_type: 'mi',
      has_active_subscription: true,
    });
  });

  it('does not let an expired $997 Pro Giant bundle override a live $52 Pro Member subscription on a duplicate ID', async () => {
    state.customers = [
      { id: 'cus_a_bundle_old', email: 'bundle-sub@example.com' },
      { id: 'cus_b_sub_live', email: 'bundle-sub@example.com' },
    ];
    state.chargesByCustomer = new Map([
      [
        'cus_a_bundle_old',
        {
          data: [
            {
              status: 'succeeded',
              amount: 99700,
              amount_refunded: 0,
              livemode: true,
              description: 'Pro Giant Bundle',
              created_at: '2022-01-15T00:00:00Z',
            },
          ],
          error: null,
        },
      ],
    ]);
    state.subsByCustomer = new Map([
      ['cus_b_sub_live', { data: [{ status: 'active', plan_amount: 5200, plan_interval: 'month' }], error: null }],
    ]);

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(state.upsertedRows).toHaveLength(1);
    expect(state.upsertedRows[0]).toMatchObject({
      email: 'bundle-sub@example.com',
      customer_id: 'cus_b_sub_live',
      classification: 'pro_member_active',
      briefings_access: 'subscription',
      briefings_expiry: null,
      has_active_subscription: true,
    });
  });

  it('continues keyset pagination until an explicit empty page even when PostgREST max-rows cap is smaller than requested page size (#3127)', async () => {
    state.serverMaxRows = 2; // Server caps responses at 2 rows even though query asks for limit(1000)
    state.customers = [
      { id: 'cus_01_empty_dup', email: 'split-across-pages@example.com' },
      { id: 'cus_02_other', email: 'other1@example.com' },
      { id: 'cus_03_other', email: 'other2@example.com' },
      { id: 'cus_04_other', email: 'other3@example.com' },
      { id: 'cus_05_paid_dup', email: 'SPLIT-ACROSS-PAGES@example.com' },
    ];
    state.chargesByCustomer.clear();
    state.subsByCustomer = new Map([
      ['cus_05_paid_dup', { data: [{ status: 'active', plan_amount: 5200, plan_interval: 'month' }], error: null }],
    ]);

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(true);
    // 3 non-empty pages (2, 2, 1) + 1 explicit empty terminal page (0) = 4 fetches
    expect(state.customerPageFetches).toBe(4);
    expect(state.upsertedRows).toHaveLength(4);
    const splitRow = state.upsertedRows.find((r) => r.email === 'split-across-pages@example.com');
    expect(splitRow).toMatchObject({
      customer_id: 'cus_05_paid_dup',
      classification: 'pro_member_active',
      briefings_access: 'subscription',
      has_active_subscription: true,
    });
  });

  it('aborts with zero classification writes if the pagination cursor fails to advance (#3127)', async () => {
    state.serverMaxRows = 1;
    state.ignoreCursorGt = true; // Broken pagination returns the same row again
    state.customers = [
      { id: 'cus_01', email: 'one@example.com' },
      { id: 'cus_02', email: 'two@example.com' },
    ];
    state.chargesByCustomer.clear();
    state.subsByCustomer.clear();

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(json.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows).toHaveLength(0);
    expect(json.errors.some((e: string) => /cursor did not advance/i.test(e))).toBe(true);
  });
});
