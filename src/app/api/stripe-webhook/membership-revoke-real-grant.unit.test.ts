/**
 * Reviewer B (Gemini) on #3080: the Pro Member revoke acked 200 and left Pro live when the user_profiles read or write
 * failed. The earlier route tests mock applyMemberGrant, which hid it. Here the REAL route, the REAL applyMemberGrant
 * and the REAL briefings access check run against an in-memory database; only Stripe, KV and the network are faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { MEMBERSHIP_GRANT_ACTOR } from '@/lib/billing/membership-pro';
import { purchasesQuery } from '@/lib/billing/__test-helpers__/postgrest-purchases-mock';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  profiles: [] as Row[],
  grants: [] as Row[],
  kv: new Map<string, unknown>(),
  profileUpdateFails: false,
  profileSelectFails: false,
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => h.kv.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { h.kv.set(k, v); return 'OK'; }),
    del: vi.fn(async (k: string) => { h.kv.delete(k); return 1; }),
  },
}));
vi.mock('@/lib/mindy/advocate-accounts', () => ({ isAdvocateAccount: () => false, advocateStatus: () => false, getAdvocateName: () => null, ADVOCATE_REGISTRY_UNAVAILABLE: 'advocate registry unavailable' }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/access/grant-audit', () => ({ recordAccessGrant: vi.fn(async () => undefined) }));
vi.mock('@/lib/stripe/subscription-mirror', () => ({ mirrorSubscription: async () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({ provisionTeamWorkspace: vi.fn(async () => undefined) }));
vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = { constructEvent: (body: string) => JSON.parse(body) };
    customers = {
      retrieve: async () => ({ id: 'cus_1', email: 'member@example.com', deleted: false }),
      list: () => ({
        then: (res: (v: unknown) => unknown) => Promise.resolve(res({ data: [{ id: 'cus_1', email: 'member@example.com' }] })),
        async *[Symbol.asyncIterator]() { yield { id: 'cus_1', email: 'member@example.com' }; },
      }),
    };
    subscriptions = { list: () => ({ async *[Symbol.asyncIterator]() { /* no other live subscription */ } }) };
  }
  return { default: FakeStripe };
});

function table(name: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  let single = false;
  const rowsOf = (): Row[] => (name === 'user_profiles' ? h.profiles : name === 'mi_admin_grants' ? h.grants : []);
  const run = () => {
    if (patch) {
      if (name === 'user_profiles' && h.profileUpdateFails && 'access_briefings' in patch) return { data: null, error: { message: 'profile write failed' } };
      for (const r of rowsOf().filter((x) => filters.every((f) => f(x)))) Object.assign(r, patch);
      return { data: null, error: null };
    }
    if (name === 'user_profiles' && h.profileSelectFails) return { data: null, error: { message: 'profile read failed' } };
    const matched = rowsOf().filter((x) => filters.every((f) => f(x)));
    return { data: single ? (matched[0] ?? null) : [...matched].reverse(), error: null };
  };
  const q: Record<string, unknown> = {};
  Object.assign(q, {
    select: () => q,
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return patch ? Promise.resolve(run()) : q; },
    in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return q; },
    is: () => q,
    not: () => q,
    order: () => q,
    limit: () => q,
    maybeSingle: async () => { single = true; return run(); },
    update: (p: Row) => { patch = p; return q; },
    insert: async (p: Row) => { if (name === 'mi_admin_grants') h.grants.push(p); return { error: null }; },
    then: (res: (v: unknown) => unknown) => res(run()),
  });
  return q;
}
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (name: string) => (name === 'purchases' ? purchasesQuery([]) : table(name)),
    rpc: async () => ({ error: null }),
    auth: { admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } },
  }),
}));

const fhcItem = { price: { id: 'price_fhc', product: 'prod_TaiXlKb350EIQs', metadata: {} } };
const cancel = (id: string) => ({
  id, type: 'customer.subscription.deleted', livemode: true, created: Math.floor(Date.now() / 1000),
  data: { object: { id: 'sub_fhc', customer: 'cus_1', status: 'canceled', metadata: {}, items: { data: [fhcItem] } } },
});
async function post(evt: unknown) {
  const { POST } = await import('./route');
  return POST(new NextRequest('http://localhost/api/stripe-webhook', { method: 'POST', body: JSON.stringify(evt), headers: { 'stripe-signature': 't=1,v1=x' } }));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.profiles = [{ email: 'member@example.com', user_id: 'u1', access_briefings: true, access_team: false, access_hunter_pro: true, access_assassin_standard: true }];
  h.grants = [{ target_email: 'member@example.com', actor_email: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'pro' }];
  h.kv = new Map([['briefings:member@example.com', 'true'], ['ma:member@example.com', 'true'], ['ospro:member@example.com', 'true']]);
  h.profileUpdateFails = false;
  h.profileSelectFails = false;
});

const grantRows = () => h.grants.filter((g) => g.action === 'revoke');

describe('Pro Member revoke through the real applyMemberGrant', () => {
  it('a failed user_profiles UPDATE answers 500, keeps the FHC work, writes no revoke row, and the redelivery removes Pro', async () => {
    h.profileUpdateFails = true;
    const evt = cancel('evt_real_update_fail');
    const first = await post(evt);
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ received: false, action: 'revocation_incomplete', reason: 'membership_revoke_failed' });
    expect(h.profiles[0].access_briefings).toBe(true); // Pro is genuinely still live, so a 200 here would have stranded it
    expect(h.profiles[0]).toMatchObject({ access_hunter_pro: false, access_assassin_standard: false }); // FHC work preserved
    expect(grantRows()).toEqual([]);

    h.profileUpdateFails = false;
    const replay = await post(evt);
    expect(replay.status).toBe(200);
    expect(h.profiles[0].access_briefings).toBe(false);
    expect(h.kv.has('briefings:member@example.com')).toBe(false);
    expect(grantRows()).toHaveLength(1);
    const { hasBriefingsAccess } = await import('@/lib/briefings/access');
    expect(await hasBriefingsAccess('member@example.com')).toBe(false);
  });

  it('a failed user_profiles SELECT answers 500 (unknown is not "nothing to revoke"), and the redelivery removes Pro', async () => {
    h.profileSelectFails = true;
    const evt = cancel('evt_real_select_fail');
    const first = await post(evt);
    expect(first.status).toBe(500);
    expect(h.profiles[0].access_briefings).toBe(true);
    expect(grantRows()).toEqual([]);

    h.profileSelectFails = false;
    const replay = await post(evt);
    expect(replay.status).toBe(200);
    expect(h.profiles[0].access_briefings).toBe(false);
    expect(grantRows()).toHaveLength(1);
  });
});
