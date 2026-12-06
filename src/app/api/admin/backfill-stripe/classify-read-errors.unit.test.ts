/**
 * Unknown-is-never-zero regression tests for computeAllClassifications() in
 * /api/admin/backfill-stripe?mode=classify.
 *
 * Regression: computeAllClassifications ignored Supabase read errors on stripe_charges and
 * stripe_subscriptions, coerced null -> [], and upserted total_spend: 0, charge_count: 0,
 * has_active_subscription: false, briefings_access: 'none' right over a paying customer's
 * customer_classifications row (revoking daily briefings and wiping lifetime/spend data).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  customers: [] as Array<{ id: string; email: string }>,
  customersPage2Error: null as string | null,
  chargesByCustomer: new Map<string, { data: unknown[] | null; error: { message: string } | null }>(),
  subsByCustomer: new Map<string, { data: unknown[] | null; error: { message: string } | null }>(),
  upsertedRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      let customerIdFilter: string | null = null;
      let isLimitOne = false;
      let rangeFrom: number | null = null;
      let rangeTo: number | null = null;

      const execSelect = () => {
        if (isLimitOne) return { data: [], error: null };
        if (table === 'stripe_customers') {
          if (rangeFrom !== null && rangeTo !== null) {
            if (rangeFrom > 0 && state.customersPage2Error) {
              return { data: null, error: { message: state.customersPage2Error } };
            }
            return { data: state.customers.slice(rangeFrom, rangeTo + 1), error: null };
          }
          // PostgREST default 1,000-row cap when caller does not paginate with .range()
          return { data: state.customers.slice(0, 1000), error: null };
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
        not: () => q,
        order: () => q,
        limit: (n: number) => {
          if (n === 1) isLimitOne = true;
          return q;
        },
        range: (from: number, to: number) => {
          rangeFrom = from;
          rangeTo = to;
          return q;
        },
        upsert: async (row: Record<string, unknown>) => {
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
  getStripe: () => ({}),
}));

import { GET } from './route';

function classifyReq() {
  return new Request('https://internal.local/api/admin/backfill-stripe?mode=classify&password=test-admin-pw');
}

beforeEach(() => {
  state.customers = [
    { id: 'cus_paid', email: 'paid@example.com' },
    { id: 'cus_healthy', email: 'healthy@example.com' },
  ];
  state.customersPage2Error = null;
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

  it('preserves existing classification when stripe_subscriptions read fails', async () => {
    state.chargesByCustomer.set('cus_paid', { data: [], error: null });
    state.subsByCustomer.set('cus_paid', { data: null, error: { message: 'statement timeout' } });

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(json.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows.map((r) => r.email)).toEqual(['healthy@example.com']);
  });

  it('treats null data (even without error object) as unknown and refuses to overwrite with zero', async () => {
    state.chargesByCustomer.set('cus_paid', { data: null, error: null });
    state.subsByCustomer.set('cus_paid', { data: null, error: null });

    const res = await GET(classifyReq());
    const json = await res.json();

    expect(json.success).toBe(false);
    expect(json.stats.classifications.errors).toBe(1);
    expect(state.upsertedRows.map((r) => r.email)).toEqual(['healthy@example.com']);
  });

  it('paginates stripe_customers beyond 1,000 rows and surfaces page-read failures', async () => {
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

    // Page 2 failure must surface as an error rather than silent truncation
    state.upsertedRows = [];
    state.customersPage2Error = 'db blip on page 2';
    const res2 = await GET(classifyReq());
    const json2 = await res2.json();
    expect(json2.success).toBe(false);
    expect(json2.stats.classifications.errors).toBeGreaterThanOrEqual(1);
  });
});
