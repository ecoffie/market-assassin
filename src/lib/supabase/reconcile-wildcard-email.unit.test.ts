/**
 * reconcileEntitlementsFromPurchases GRANTS flags on every new profile (getOrCreateProfile). A profile email made of
 * LIKE wildcards (`*@example.com`) must never inherit another buyer's purchases.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purchasesQuery } from '@/lib/billing/__test-helpers__/postgrest-purchases-mock';

const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], profileWrites: 0 }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === 'purchases') return purchasesQuery(h.rows);
      h.profileWrites += 1;
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, { select: chain, update: chain, upsert: chain, insert: chain, eq: chain, maybeSingle: async () => ({ data: null, error: null }), single: async () => ({ data: null, error: null }), then: (r: (v: unknown) => unknown) => r({ data: null, error: null }) });
      return q;
    },
  }),
}));
vi.mock('@/lib/briefings/access', () => ({ grantBriefingsAccess: vi.fn() }));

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.rows = [{ user_email: 'victim@example.com', tier: null, bundle: 'ultimate-govcon-bundle', status: 'completed', superseded_by: null }];
  h.profileWrites = 0;
});

describe('reconcileEntitlementsFromPurchases never matches by pattern', () => {
  it.each(['*@example.com', '%@example.com', '_ictim@example.com'])('%s inherits nothing', async (email) => {
    const { reconcileEntitlementsFromPurchases } = await import('./user-profiles');
    const r = await reconcileEntitlementsFromPurchases(email);
    expect(r.tiers).toEqual([]);
    expect(r.applied).toEqual({});
    expect(h.profileWrites).toBe(0);
  });

  it('the real owner still gets their purchase replayed', async () => {
    const { reconcileEntitlementsFromPurchases } = await import('./user-profiles');
    const r = await reconcileEntitlementsFromPurchases('Victim@Example.com');
    expect(r.tiers).toEqual(['ultimate-govcon-bundle']);
  });
});
