/**
 * #2526 Codex B regressions:
 * 1. Charge billing_details.email / receipt_email can belong to a third party (AP/finance/cardholder).
 *    They must NEVER populate canonical stripe_customers.email (which paid-status.ts reads for entitlements);
 *    they go ONLY into reporting-only metadata (recovered_contact_email / recovered_contact_source).
 * 2. Metadata updates use compare-and-set on the observed metadata snapshot with retry so a concurrent
 *    writer's metadata changes are never overwritten.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const stripeState = vi.hoisted(() => ({ list: vi.fn(), invoice: vi.fn() }));

type CustomerRow = { id: string; email: string; metadata: Record<string, unknown> | null };

const dbState = vi.hoisted(() => ({
  charges: [] as Record<string, unknown>[],
  customers: new Map<string, CustomerRow>(),
  beforeFirstUpdateHook: null as null | (() => void),
  updateCalls: 0,
}));

function makeDb() {
  return {
    from: (table: string) => ({
      select: () => ({
        order: () => ({
          limit: async () => {
            const sorted = [...dbState.charges].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
            return { data: sorted.slice(0, 1), error: null };
          },
        }),
        in: async (_c: string, ids: string[]) => ({
          data: dbState.charges.filter((r) => ids.includes(r.id as string)),
          error: null,
        }),
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => {
            const row = dbState.customers.get(id);
            if (!row) return { data: null, error: null };
            return {
              data: {
                email: row.email,
                metadata: row.metadata === null ? null : structuredClone(row.metadata),
              },
              error: null,
            };
          },
        }),
      }),
      upsert: async (rows: Record<string, unknown> | Record<string, unknown>[], opts?: { ignoreDuplicates?: boolean }) => {
        const list = Array.isArray(rows) ? rows : [rows];
        if (table === 'stripe_customers') {
          for (const row of list) {
            const id = String(row.id);
            if (!opts?.ignoreDuplicates || !dbState.customers.has(id)) {
              dbState.customers.set(id, {
                id,
                email: String(row.email ?? ''),
                metadata: (row.metadata as Record<string, unknown> | null) ?? {},
              });
            }
          }
          return { error: null };
        }
        for (const row of list) {
          dbState.charges = dbState.charges.filter((r) => r.id !== row.id);
          dbState.charges.push(row);
        }
        return { error: null };
      },
      update: (patch: { email?: string; metadata?: Record<string, unknown> }) => {
        const eqFilters: Record<string, unknown> = {};
        const isFilters: Record<string, unknown> = {};
        const q = {
          eq: (col: string, val: unknown) => {
            eqFilters[col] = val;
            return q;
          },
          is: (col: string, val: unknown) => {
            isFilters[col] = val;
            return q;
          },
          then: (resolve: (v: unknown) => void) => {
            dbState.updateCalls++;
            if (dbState.updateCalls === 1 && dbState.beforeFirstUpdateHook) {
              const hook = dbState.beforeFirstUpdateHook;
              dbState.beforeFirstUpdateHook = null;
              hook();
            }
            const row = dbState.customers.get(String(eqFilters.id));
            if (!row) return resolve({ count: 0, error: null });
            if ('email' in eqFilters && row.email !== eqFilters.email) {
              return resolve({ count: 0, error: null });
            }
            if ('metadata' in eqFilters) {
              // Require serialized JSON string (matching PostgREST JSONB eq semantics, never "[object Object]").
              if (typeof eqFilters.metadata !== 'string') {
                return resolve({ count: 0, error: { message: 'invalid input syntax for type json: [object Object]' } });
              }
              if (JSON.stringify(row.metadata) !== eqFilters.metadata) {
                return resolve({ count: 0, error: null });
              }
            }
            if ('metadata' in isFilters) {
              if (row.metadata !== isFilters.metadata) {
                return resolve({ count: 0, error: null });
              }
            }
            if (patch.email !== undefined) row.email = patch.email;
            if (patch.metadata !== undefined) row.metadata = structuredClone(patch.metadata);
            return resolve({ count: 1, error: null });
          },
        };
        return q;
      },
    }),
  };
}

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({ charges: { list: stripeState.list }, invoices: { retrieve: stripeState.invoice } }),
}));
vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => makeDb(),
}));

import { syncChargesIncremental } from './charge-sync';
import { fillBlankCustomerEmail, recordRecoveredContactEmail } from './subscription-mirror';

const T0 = Date.parse('2026-06-11T00:00:00Z') / 1000;

describe('#2526 Codex B regressions: unverified receipt isolation & CAS metadata retry', () => {
  beforeEach(() => {
    stripeState.list.mockReset();
    stripeState.invoice.mockReset();
    dbState.charges = [{ id: 'ch_seed', created_at: '2026-06-11T00:00:00.000Z', metadata: {} }];
    dbState.customers.clear();
    dbState.beforeFirstUpdateHook = null;
    dbState.updateCalls = 0;
  });

  it('different receipt_email / billing_details.email never populates canonical stripe_customers.email (entitlement-safe)', async () => {
    stripeState.list.mockResolvedValue({
      data: [
        {
          id: 'ch_ap_receipt',
          created: T0 + 86_400,
          livemode: true,
          status: 'succeeded',
          amount: 14900,
          currency: 'usd',
          description: null,
          billing_details: { email: null },
          receipt_email: 'ap-finance@othercompany.com',
          invoice: null,
          payment_intent: null,
          refunded: false,
          amount_refunded: 0,
          metadata: {},
          customer: { id: 'cus_del_receipt', deleted: true },
        },
        {
          id: 'ch_cardholder',
          created: T0 + 2 * 86_400,
          livemode: true,
          status: 'succeeded',
          amount: 14900,
          currency: 'usd',
          description: null,
          billing_details: { email: 'CardHolder@Corp.com' },
          receipt_email: 'ap-other@corp.com',
          invoice: null,
          payment_intent: null,
          refunded: false,
          amount_refunded: 0,
          metadata: {},
          customer: { id: 'cus_del_billing', deleted: true },
        },
      ],
      has_more: false,
    });

    const res = await syncChargesIncremental({ deadlineMs: Date.now() + 60_000 });
    expect(res.ok).toBe(true);

    const receiptRow = dbState.customers.get('cus_del_receipt')!;
    // Canonical email MUST remain blank so paid-status.ts never attributes charges/subs to ap-finance@othercompany.com
    expect(receiptRow.email).toBe('');
    expect(receiptRow.metadata).toMatchObject({
      recovered_contact_email: 'ap-finance@othercompany.com',
      recovered_contact_source: 'charge_receipt_email',
    });

    const billingRow = dbState.customers.get('cus_del_billing')!;
    expect(billingRow.email).toBe('');
    expect(billingRow.metadata).toMatchObject({
      recovered_contact_email: 'cardholder@corp.com',
      recovered_contact_source: 'charge_billing_details',
    });

    // Simulate paid-status.ts:396 canonical lookup by email — neither third-party address matches any customer row
    const matchingForAp = [...dbState.customers.values()].filter(
      (c) => c.email.toLowerCase() === 'ap-finance@othercompany.com',
    );
    expect(matchingForAp).toEqual([]);
  });

  it('archived latest_invoice email differing from verified account owner never populates canonical stripe_customers.email', async () => {
    dbState.customers.set('cus_del_archived', {
      id: 'cus_del_archived',
      email: '',
      metadata: {},
    });

    const res = await recordRecoveredContactEmail(makeDb(), 'cus_del_archived', 'ReassignedOwner@Corp.com', 'latest_invoice');
    expect(res).toEqual({ recorded: true });
    expect(dbState.customers.get('cus_del_archived')).toEqual({
      id: 'cus_del_archived',
      email: '',
      metadata: {
        recovered_contact_email: 'reassignedowner@corp.com',
        recovered_contact_source: 'latest_invoice',
      },
    });

    // Simulate paid-status.ts:396 canonical email lookup — never attributes cus_del_archived to reassignedowner@corp.com
    const matching = [...dbState.customers.values()].filter(
      (c) => c.email.toLowerCase() === 'reassignedowner@corp.com',
    );
    expect(matching).toEqual([]);
  });

  it('fillBlankCustomerEmail uses CAS on metadata snapshot and retries without clobbering concurrent metadata updates (leaving canonical email blank)', async () => {
    dbState.customers.set('cus_race', {
      id: 'cus_race',
      email: '',
      metadata: { source: 'mcp_autorecharge' },
    });

    // Simulate another writer mutating metadata after our first select() and before our first update()
    dbState.beforeFirstUpdateHook = () => {
      const current = dbState.customers.get('cus_race')!;
      current.metadata = { ...(current.metadata || {}), team_id: 'team_concurrent_99' };
    };

    const res = await fillBlankCustomerEmail(makeDb(), 'cus_race', 'Owner@Corp.com', 'latest_invoice');
    expect(res).toEqual({ filled: true });
    expect(dbState.updateCalls).toBe(2); // Attempt 1 failed CAS (count 0), Attempt 2 merged fresh metadata and succeeded
    expect(dbState.customers.get('cus_race')).toEqual({
      id: 'cus_race',
      email: '',
      metadata: {
        source: 'mcp_autorecharge',
        team_id: 'team_concurrent_99',
        recovered_contact_email: 'owner@corp.com',
        recovered_contact_source: 'latest_invoice',
      },
    });
  });

  it('CAS metadata filter serializes as valid JSON for PostgREST (never eq.[object Object])', async () => {
    const { PostgrestClient } = await import('@supabase/postgrest-js');
    const capturedUrls: string[] = [];
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      fetch: async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedUrls.push(url);
        if (capturedUrls.length === 1) {
          return new Response(JSON.stringify({ email: '', metadata: { source: 'mcp_autorecharge' } }), {
            status: 200,
            headers: { 'content-type': 'application/vnd.pgrst.object+json' },
          });
        }
        return new Response(null, {
          status: 204,
          headers: { 'content-range': '0-0/1' },
        });
      },
    });

    const res = await fillBlankCustomerEmail(client as never, 'cus_pgrst', 'owner@corp.com', 'latest_invoice');
    expect(res).toEqual({ filled: true });
    expect(capturedUrls).toHaveLength(2);
    const updateUrl = capturedUrls[1];
    expect(updateUrl).not.toContain('%5Bobject+Object%5D');
    expect(updateUrl).not.toContain('[object Object]');
    expect(decodeURIComponent(updateUrl)).toContain('metadata=eq.{"source":"mcp_autorecharge"}');
  });

  it('fillBlankCustomerEmail stops cleanly without overwriting if another writer fills email during the CAS race', async () => {
    dbState.customers.set('cus_email_race', {
      id: 'cus_email_race',
      email: '',
      metadata: { source: 'initial' },
    });

    dbState.beforeFirstUpdateHook = () => {
      const current = dbState.customers.get('cus_email_race')!;
      current.email = 'canonical@owner.com';
      current.metadata = { source: 'initial', winner: 'stripe_full_sync' };
    };

    const res = await fillBlankCustomerEmail(makeDb(), 'cus_email_race', 'stale@invoice.com', 'latest_invoice');
    expect(res).toEqual({ filled: false });
    expect(dbState.customers.get('cus_email_race')).toEqual({
      id: 'cus_email_race',
      email: 'canonical@owner.com',
      metadata: { source: 'initial', winner: 'stripe_full_sync' },
    });
  });
});
