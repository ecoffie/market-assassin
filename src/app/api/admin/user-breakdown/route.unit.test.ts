import { beforeAll, describe, expect, it, vi } from 'vitest';

const report = vi.hoisted(() => ({ value: { ok: false, reason: 'not_configured' } as unknown }));
vi.mock('@/lib/billing/legacy-tool-buyers', () => ({ loadOwnPurchases: async () => report.value }));
vi.mock('@supabase/supabase-js', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'order', 'range', 'eq', 'in', 'not', 'gte', 'limit', 'is', 'or']) chain[m] = () => chain;
  (chain as { then: unknown }).then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
  return { createClient: () => chain };
});

beforeAll(() => { process.env.ADMIN_PASSWORD = 'test-admin'; process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake'; });

async function call() {
  vi.resetModules();
  const { GET } = await import('./route');
  const { NextRequest } = await import('next/server');
  const res = await GET(new NextRequest('http://localhost/api/admin/user-breakdown?password=test-admin'));
  return res.json();
}

describe('GET /api/admin/user-breakdown: purchase records unreadable is unknown, never zero', () => {
  it('unavailable: purchase-derived numbers are null and purchase_records says so', async () => {
    report.value = { ok: false, reason: 'purchases_canonical read failed: down' };
    const j = await call();
    expect(j.purchase_records).toBe('unavailable');
    expect(j.summary.total_purchases).toBeNull();
    expect(j.summary.unique_buyers).toBeNull();
    expect(j.summary.free_users).toBeNull();
    expect(j.total_paying_customers).toBeNull();
    expect(j.tier_assignment.oh_free.count).toBeNull();
    expect(j.errors.purchases).toMatch(/unavailable/);
  });
  it('available with no purchases: a genuine 0', async () => {
    report.value = { ok: true, purchases: [] };
    const j = await call();
    expect(j.purchase_records).toBe('available');
    expect(j.summary.total_purchases).toBe(0);
    expect(j.total_paying_customers).toBe(0);
  });
});
