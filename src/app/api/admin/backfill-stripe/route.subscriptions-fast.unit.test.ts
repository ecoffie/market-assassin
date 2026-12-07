/**
 * #2526 + #3124 integration unit test for GET /api/admin/backfill-stripe?mode=backfill&type=subscriptions-fast:
 * Verifies that after merging #3124 (WeakSet internal auth) and #2526 (deleted-customer email recovery):
 * 1. An internal WeakSet request executes subscriptions-fast without ADMIN_PASSWORD.
 * 2. Full customers refresh with onConflict:'id' while bare/deleted customers use ignoreDuplicates:true.
 * 3. Subscription rows land BEFORE deleted-customer invoice email recovery runs.
 * 4. For a deleted customer with multiple subscriptions, the newest invoice's customer_email wins.
 * 5. A customer seen bare on an earlier sub and full on a later sub is refreshed as full and skips bare recovery.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createInternalBackfillRequest } from '@/lib/stripe/internal-backfill-auth';

type CustomerRow = { id: string; email: string; metadata: Record<string, unknown> | null };

const state = vi.hoisted(() => ({
  subscriptions: [] as Record<string, unknown>[],
  customers: new Map<string, CustomerRow>(),
  opLog: [] as string[],
  customerUpsertCalls: [] as Array<{ ids: string[]; ignoreDuplicates: boolean }>,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => ({
      select: () => ({
        limit: async () => ({ data: [], error: null }),
        eq: (_col: string, id: string) => ({
          maybeSingle: async () => {
            const row = state.customers.get(id);
            return {
              data: row ? { email: row.email, metadata: row.metadata === null ? null : structuredClone(row.metadata) } : null,
              error: null,
            };
          },
        }),
      }),
      upsert: async (rows: Record<string, unknown>[], opts?: { ignoreDuplicates?: boolean }) => {
        const list = Array.isArray(rows) ? rows : [rows];
        if (table === 'stripe_customers') {
          state.opLog.push(opts?.ignoreDuplicates ? 'upsert:customers_bare' : 'upsert:customers_full');
          state.customerUpsertCalls.push({
            ids: list.map((r) => String(r.id)),
            ignoreDuplicates: Boolean(opts?.ignoreDuplicates),
          });
          for (const r of list) {
            const id = String(r.id);
            if (!opts?.ignoreDuplicates || !state.customers.has(id)) {
              state.customers.set(id, {
                id,
                email: String(r.email ?? ''),
                metadata: (r.metadata as Record<string, unknown> | null) ?? {},
              });
            }
          }
          return { error: null };
        }
        if (table === 'stripe_subscriptions') {
          state.opLog.push('upsert:subscriptions');
        }
        return { error: null };
      },
      update: (patch: { email?: string; metadata?: Record<string, unknown> }) => {
        const eqFilters: Record<string, unknown> = {};
        const q = {
          eq: (col: string, val: unknown) => {
            eqFilters[col] = val;
            return q;
          },
          is: () => q,
          then: (resolve: (v: unknown) => void) => {
            state.opLog.push(`recover:${String(eqFilters.id)}`);
            const row = state.customers.get(String(eqFilters.id));
            if (!row || row.email !== eqFilters.email) {
              return resolve({ count: 0, error: null });
            }
            if ('metadata' in eqFilters && JSON.stringify(row.metadata) !== eqFilters.metadata) {
              return resolve({ count: 0, error: null });
            }
            if (patch.email !== undefined) row.email = patch.email;
            if (patch.metadata !== undefined) row.metadata = structuredClone(patch.metadata);
            return resolve({ count: 1, error: null });
          },
        };
        return q;
      },
    }),
  }),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    subscriptions: {
      list: vi.fn(async () => ({ data: state.subscriptions, has_more: false })),
    },
  }),
}));

import { GET } from './route';

describe('GET /api/admin/backfill-stripe subscriptions-fast (#2526 + #3124)', () => {
  beforeEach(() => {
    state.subscriptions = [];
    state.customers.clear();
    state.opLog = [];
    state.customerUpsertCalls = [];
  });

  it('recovers newest invoice email after subscription upserts via internal WeakSet auth and keeps full customers dominant', async () => {
    // Existing customer whose email was previously recovered must NOT be wiped by bare upsert
    state.customers.set('cus_existing_recovered', {
      id: 'cus_existing_recovered',
      email: 'already@recovered.com',
      metadata: { email_source: 'latest_invoice' },
    });

    state.subscriptions = [
      // Deleted customer with an older invoice email first, then a newer invoice email
      {
        id: 'sub_del_old',
        status: 'canceled',
        livemode: true,
        created: 1_700_000_000,
        customer: { id: 'cus_del_multi', deleted: true },
        latest_invoice: { customer_email: 'old@corp.com', created: 1_700_000_100 },
        items: { data: [{ plan: { id: 'p', amount: 14900, interval: 'month' } }] },
      },
      {
        id: 'sub_del_new',
        status: 'canceled',
        livemode: true,
        created: 1_700_100_000,
        customer: { id: 'cus_del_multi', deleted: true },
        latest_invoice: { customer_email: 'Newest@Corp.com', created: 1_700_200_000 },
        items: { data: [{ plan: { id: 'p', amount: 14900, interval: 'month' } }] },
      },
      // Existing recovered customer seen as deleted again
      {
        id: 'sub_existing_del',
        status: 'canceled',
        livemode: true,
        created: 1_700_050_000,
        customer: { id: 'cus_existing_recovered', deleted: true },
        latest_invoice: { customer_email: 'other@ignored.com', created: 1_700_050_100 },
        items: { data: [{ plan: { id: 'p', amount: 14900, interval: 'month' } }] },
      },
      // Customer seen bare first, then full later in the same run
      {
        id: 'sub_mixed_bare',
        status: 'canceled',
        livemode: true,
        created: 1_700_000_000,
        customer: 'cus_mixed',
        latest_invoice: { customer_email: 'stale-bare@corp.com', created: 1_700_000_050 },
        items: { data: [{ plan: { id: 'p', amount: 14900, interval: 'month' } }] },
      },
      {
        id: 'sub_mixed_full',
        status: 'active',
        livemode: true,
        created: 1_700_300_000,
        customer: { id: 'cus_mixed', email: 'full@corp.com', name: 'Full', phone: null, metadata: {}, created: 1_690_000_000, livemode: true },
        latest_invoice: null,
        items: { data: [{ plan: { id: 'p', amount: 14900, interval: 'month' } }] },
      },
    ];

    const req = createInternalBackfillRequest('subscriptions-fast');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.stats.subscriptions.inserted).toBe(5);

    // Ordering: customers (full, bare) -> subscriptions -> deleted-customer email recovery
    const subIdx = state.opLog.indexOf('upsert:subscriptions');
    const recoverIdx = state.opLog.indexOf('recover:cus_del_multi');
    expect(subIdx).toBeGreaterThan(-1);
    expect(recoverIdx).toBeGreaterThan(subIdx);

    // Full customer won over bare and was NOT sent through bare recovery
    expect(state.customerUpsertCalls).toEqual([
      { ids: ['cus_mixed'], ignoreDuplicates: false },
      { ids: ['cus_del_multi', 'cus_existing_recovered'], ignoreDuplicates: true },
    ]);
    expect(state.opLog).not.toContain('recover:cus_mixed');
    expect(state.customers.get('cus_mixed')!.email).toBe('full@corp.com');

    // Newest invoice email won for cus_del_multi in reporting-only metadata; canonical email stays blank
    expect(state.customers.get('cus_del_multi')).toEqual({
      id: 'cus_del_multi',
      email: '',
      metadata: {
        recovered_contact_email: 'newest@corp.com',
        recovered_contact_source: 'latest_invoice',
      },
    });

    // Previously recovered customer email survived bare upsert untouched
    expect(state.customers.get('cus_existing_recovered')!.email).toBe('already@recovered.com');
  });
});
