import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { refreshSubscriptionStamp, repairLapsingSubscriptionStamps } from './refresh-subscription-stamp';

const NOW = Date.parse('2020-12-26T12:00:00Z');
const OLD_END = '2020-12-27T00:00:00.000Z';
const NEW_END = '2021-01-27T00:00:00.000Z';

function fakeDb(opts: { row: Record<string, unknown> | null; subs: Array<Record<string, unknown>>; failClassificationRead?: boolean; customers?: Array<{ id: string; email: string }>; subsByCustomer?: Record<string, Array<Record<string, unknown>>> }) {
  const updates: Array<Record<string, unknown>> = [];
  const db = {
    from(table: string) {
      const q: Record<string, unknown> = {};
      let patch: Record<string, unknown> | null = null;
      let inIds: string[] | null = null;
      const data = () => {
        if (table === 'stripe_customers') return opts.customers ?? [{ id: 'cus_1', email: 'payer@example.com' }];
        if (table === 'stripe_subscriptions') {
          if (!opts.subsByCustomer) return opts.subs;
          return (inIds || []).flatMap((id) => opts.subsByCustomer![id] || []);
        }
        if (table === 'customer_classifications') return opts.row ? [{ email: 'payer@example.com', ...opts.row }] : [];
        return [];
      };
      for (const m of ['select', 'eq', 'ilike', 'limit', 'gte', 'lte']) q[m] = () => q;
      q.in = (_c: string, v: string[]) => { inIds = v; return q; };
      q.maybeSingle = async () => (table === 'customer_classifications' && opts.failClassificationRead
        ? { data: null, error: { message: 'timeout' } }
        : { data: data()[0] ?? null, error: null });
      q.update = (p: Record<string, unknown>) => { patch = p; return q; };
      q.then = (onF: (v: unknown) => unknown) => {
        if (patch) { updates.push(patch); return Promise.resolve({ error: null }).then(onF); }
        return Promise.resolve({ data: data(), error: null }).then(onF);
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { db, updates };
}

describe('refreshSubscriptionStamp (renewal carries the stamp forward)', () => {
  it('a renewal advances an existing subscription expiry to the new period end', async () => {
    const { db, updates } = fakeDb({
      row: { briefings_access: 'subscription', briefings_expiry: OLD_END },
      subs: [{ status: 'active', current_period_end: NEW_END, livemode: true }],
    });
    const r = await refreshSubscriptionStamp(db, 'cus_1', NOW);
    expect(r).toMatchObject({ outcome: 'updated', access: 'subscription', expiry: NEW_END });
    expect(updates).toEqual([expect.objectContaining({ briefings_access: 'subscription', briefings_expiry: NEW_END })]);
  });

  it('a none row for a live $149 subscription is stamped', async () => {
    const { db } = fakeDb({ row: { briefings_access: 'none', briefings_expiry: null }, subs: [{ status: 'active', current_period_end: NEW_END, livemode: true }] });
    expect(await refreshSubscriptionStamp(db, 'cus_1', NOW)).toMatchObject({ outcome: 'updated', expiry: NEW_END });
  });

  it('canceled, past_due, lifetime and excluded are left as they are; a missing row is not created', async () => {
    for (const [row, status] of [
      [{ briefings_access: 'subscription', briefings_expiry: OLD_END }, 'canceled'],
      [{ briefings_access: 'subscription', briefings_expiry: OLD_END }, 'past_due'],
      [{ briefings_access: 'lifetime', briefings_expiry: null }, 'active'],
      [{ briefings_access: 'excluded', briefings_expiry: null }, 'active'],
    ] as const) {
      const { db, updates } = fakeDb({ row: { ...row }, subs: [{ status, current_period_end: NEW_END, livemode: true }] });
      expect((await refreshSubscriptionStamp(db, 'cus_1', NOW)).outcome).toBe('unchanged');
      expect(updates).toEqual([]);
    }
    const { db, updates } = fakeDb({ row: null, subs: [{ status: 'active', current_period_end: NEW_END, livemode: true }] });
    expect((await refreshSubscriptionStamp(db, 'cus_1', NOW)).outcome).toBe('skipped');
    expect(updates).toEqual([]);
  });
});

describe('the live webhook (/api/stripe-webhook) refreshes the stamp after each mirror', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/app/api/stripe-webhook/route.ts'), 'utf8');
  it('on invoice.paid and on customer.subscription.updated/deleted', () => {
    const paid = src.slice(src.indexOf("if (event.type === 'invoice.paid')"));
    expect(paid.slice(0, paid.indexOf('MCP annual subscription credit grant'))).toMatch(/mirrorSubscription\(subId\)[\s\S]*refreshStampAfterMirror\(/);
    const upd = src.slice(src.indexOf("event.type === 'customer.subscription.updated') {"));
    expect(upd.slice(0, upd.indexOf('Only process if subscription is canceled'))).toMatch(/mirrorSubscription\(subscription\.id\)[\s\S]*refreshStampAfterMirror\(/);
  });
});

describe('repairLapsingSubscriptionStamps (daily repair in sync-stripe-cache)', () => {
  it('heals a stamp that lapsed because the renewal refresh never ran', async () => {
    const { db, updates } = fakeDb({
      row: { briefings_access: 'subscription', briefings_expiry: '2020-12-20T00:00:00.000Z' },
      subs: [{ status: 'active', current_period_end: NEW_END, livemode: true }],
    });
    expect(await repairLapsingSubscriptionStamps(db, NOW)).toEqual({ complete: true, candidates: 1, updated: 1, failed: 0 });
    expect(updates[0]).toMatchObject({ briefings_access: 'subscription', briefings_expiry: NEW_END });
  });

  it('a failed refresh makes the run incomplete', async () => {
    const { db } = fakeDb({
      row: { briefings_access: 'subscription', briefings_expiry: OLD_END },
      subs: [{ status: 'active', current_period_end: NEW_END, livemode: true }],
      failClassificationRead: true,
    });
    expect(await repairLapsingSubscriptionStamps(db, NOW)).toMatchObject({ complete: false, failed: 1 });
  });
});

describe('refreshSubscriptionStampForEmail matches the email literally', () => {
  it("another customer's subscription never stamps this account (`_` is not a wildcard)", async () => {
    // The fake ilike returns every customer, as an unescaped `a_b@` pattern would match `axb@` too.
    const { db, updates } = fakeDb({
      row: { briefings_access: 'none', briefings_expiry: null },
      subs: [],
      customers: [{ id: 'cus_ab', email: 'a_b@example.com' }, { id: 'cus_axb', email: 'axb@example.com' }],
      subsByCustomer: { cus_axb: [{ status: 'active', current_period_end: NEW_END, livemode: true }] },
    });
    const { refreshSubscriptionStampForEmail } = await import('./refresh-subscription-stamp');
    expect((await refreshSubscriptionStampForEmail(db, 'a_b@example.com', NOW)).outcome).toBe('unchanged');
    expect(updates).toEqual([]);
  });
});
