import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api-auth', () => ({ getStaffRole: (e: string) => (e === 'staff@example.com' ? 'admin' : 'none') }));
vi.mock('@/lib/mindy/advocate-accounts', () => ({ isAdvocateAccount: (e: string) => e === 'advocate@example.com', advocateStatus: (e: string) => e === 'advocate@example.com' }));
vi.mock('@/lib/briefings/access', () => ({ revokeBriefingsAccess: vi.fn() }));

const { appSubVerdict, applyRevoke, ciEmailPattern, gatherGuardFacts, planHash, revokeBlockReason } = await import('./revoke-app-tier-on-cancel');
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
type Facts = Parameters<typeof revokeBlockReason>[0];

const clean: Facts = {
  email: 'p@example.com', otherLiveAppSub: false, prepaidLive: false, purchases: [], classificationAccess: null,
  manualGrant: false, teamSeat: false,
};

describe('revokeBlockReason', () => {
  it('a clean ended account may be revoked', () => {
    expect(revokeBlockReason(clean)).toBeNull();
  });

  it('a manual / comp grant on record blocks (the hand-onboarded Team Lifetime buyer)', () => {
    expect(revokeBlockReason({ ...clean, manualGrant: true })).toBe('manual_grant');
  });

  it('a Team seat in someone\'s pool blocks', () => {
    expect(revokeBlockReason({ ...clean, teamSeat: true })).toBe('team_seat');
  });

  it('a guard that cannot be established blocks (unknown is never "no")', () => {
    expect(revokeBlockReason({ ...clean, manualGrant: null })).toBe('guard_unknown:manual_grants');
    expect(revokeBlockReason({ ...clean, teamSeat: null })).toBe('guard_unknown:team_seat');
    expect(revokeBlockReason({ ...clean, otherLiveAppSub: null })).toBe('guard_unknown:other_subscriptions');
    expect(revokeBlockReason({ ...clean, purchases: null })).toBe('guard_unknown:purchases');
    expect(revokeBlockReason({ ...clean, classificationAccess: undefined })).toBe('guard_unknown:classification');
  });

  it('lifetime, bundles, prepaid, another live sub, staff and advocates block', () => {
    expect(revokeBlockReason({ ...clean, classificationAccess: 'lifetime' })).toBe('lifetime_classification');
    expect(revokeBlockReason({ ...clean, purchases: [{ product_name: 'Ultimate GovCon Bundle', amount_paid: 1 }] })).toMatch(/lifetime_purchase|legacy_bundle/);
    expect(revokeBlockReason({ ...clean, prepaidLive: true })).toBe('live_prepaid_entitlement');
    expect(revokeBlockReason({ ...clean, otherLiveAppSub: true })).toBe('other_live_app_subscription');
    expect(revokeBlockReason({ ...clean, email: 'staff@example.com' })).toBe('staff_account');
    expect(revokeBlockReason({ ...clean, email: 'advocate@example.com' })).toBe('advocate_account');
  });
});

describe('appSubVerdict: never inside a paid period', () => {
  const NOW = Date.parse('2026-11-30T12:00:00Z');
  const sub = (o: Partial<{ status: string; endedAt: string | null; periodEnd: string | null; cancelAtPeriodEnd: boolean }>) => ({
    id: 'sub_1', tier: 'pro', status: 'canceled', endedAt: '2026-10-01T00:00:00Z', periodEnd: '2026-10-01T00:00:00Z', cancelAtPeriodEnd: false, ...o,
  });

  it('canceled, ended and past current_period_end: paid access ended', () => {
    expect(appSubVerdict([sub({})], NOW).verdict).toBe('paid_access_ended');
  });

  it('canceled immediately but current_period_end still in the future: not eligible', () => {
    expect(appSubVerdict([sub({ periodEnd: '2026-12-15T00:00:00Z' })], NOW).verdict).toBe('paid_period_not_over');
  });

  it('a live, scheduled-to-cancel, past_due or unpaid subscription is not eligible', () => {
    expect(appSubVerdict([sub({ status: 'active', endedAt: null, periodEnd: '2026-12-15T00:00:00Z', cancelAtPeriodEnd: true })], NOW).verdict).toBe('scheduled_to_cancel');
    expect(appSubVerdict([sub({ status: 'past_due', endedAt: null })], NOW).verdict).toBe('still_paid');
    expect(appSubVerdict([sub({ status: 'unpaid', endedAt: null })], NOW).verdict).toBe('still_paid');
    expect(appSubVerdict([sub({}), sub({ id: 'sub_2', status: 'active', endedAt: null })], NOW).verdict).toBe('still_paid');
  });

  it('never paid (only incomplete_expired) and no subscription are not eligible', () => {
    expect(appSubVerdict([sub({ status: 'incomplete_expired', endedAt: null })], NOW).verdict).toBe('never_paid');
    expect(appSubVerdict([], NOW).verdict).toBe('no_app_sub');
  });
});

describe('planHash', () => {
  const rows = [
    { account: 'aaa', customerIds: ['cus_1'], subIds: ['sub_1'], tier: 'pro' as const },
    { account: 'bbb', customerIds: ['cus_2'], subIds: ['sub_2', 'sub_3'], tier: 'team' as const },
  ];
  it('is order-independent and changes when what would be written changes', () => {
    expect(planHash([...rows].reverse())).toBe(planHash(rows));
    expect(planHash([rows[0], { ...rows[1], tier: 'pro' }])).not.toBe(planHash(rows));
    expect(planHash([rows[0]])).not.toBe(planHash(rows));
  });
  it('is built without emails', () => {
    expect(planHash(rows.map((r) => ({ ...r, email: 'x@example.com' })))).toBe(planHash(rows));
  });
});

describe('Reviewer A/B fixes on #2823', () => {
  const NOW = Date.parse('2026-11-30T12:00:00Z');
  it('a canceled subscription with no current_period_end is period_end_unknown, never eligible', () => {
    const v = appSubVerdict([{ id: 's', tier: 'pro', status: 'canceled', endedAt: '2026-10-01T00:00:00Z', periodEnd: null, cancelAtPeriodEnd: false }], NOW);
    expect(v.verdict).toBe('period_end_unknown');
  });

  it('ciEmailPattern escapes LIKE wildcards and refuses a PostgREST * wildcard', () => {
    expect(ciEmailPattern('a_b%c@x.com')).toBe('a\\_b\\%c@x.com');
    expect(ciEmailPattern('a*b@x.com')).toBeNull();
  });

  // Minimal fake: every query returns the given rows for its table; filters are ignored, so the guard's own exact
  // post-filter is what is tested.
  const fakeSb = (rows: Record<string, Array<Record<string, unknown>>>) => {
    const q = (table: string) => {
      const chain: Record<string, unknown> = {};
      const done = { data: rows[table] ?? [], error: null };
      for (const m of ['select', 'ilike', 'eq', 'in', 'gte', 'limit']) chain[m] = () => chain;
      (chain as { then: unknown }).then = (res: (v: unknown) => unknown) => Promise.resolve(done).then(res);
      return chain;
    };
    return { from: q } as never;
  };
  const stripeNone = { customers: { list: async () => ({ data: [], has_more: false }), search: async () => ({ data: [], has_more: false }) } } as never;

  it('a MIXED-CASE manual grant or Team seat row still blocks the revoke; another address never does', async () => {
    const email = 'jane@example.com';
    const facts = await gatherGuardFacts(fakeSb({
      access_grants: [{ email: 'Jane@Example.com' }],
      org_members: [{ user_email: 'JANE@EXAMPLE.COM' }],
      mi_admin_grants: [], mcp_prepaid_entitlements: [{ user_email: 'janet@example.com' }], purchases: [], customer_classifications: [],
    }), stripeNone, email, null);
    expect(facts.manualGrant).toBe(true);
    expect(facts.teamSeat).toBe(true);
    expect(facts.prepaidLive).toBe(false);
  });

  it('applyRevoke updates the profile by row id and refuses every write for a * email', async () => {
    const calls: string[] = [];
    const sb = { from: (t: string) => ({ update: () => ({ eq: async (c: string) => { calls.push(`${t}.eq.${c}`); return { error: null }; }, ilike: async (c: string) => { calls.push(`${t}.ilike.${c}`); return { error: null }; } }) }) } as never;
    expect(await applyRevoke(sb, 'jane@example.com', 'pro', 'profile-uuid')).toEqual([]);
    expect(calls).toContain('user_profiles.eq.id');
    expect(calls).toContain('user_notification_settings.ilike.user_email');
    calls.length = 0;
    expect((await applyRevoke(sb, 'a*b@example.com', 'pro', 'p'))[0]).toMatch(/cannot match it exactly/);
    expect(calls).toEqual([]);
  });

  it('the script refuses --out inside the repo by repo root (not cwd), always verifies, and logs no emails from guards', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/revoke-cancelled-app-tier.ts'), 'utf8');
    expect(script).toContain('isInside(OUT, REPO_ROOT)');
    expect(script).not.toMatch(/startsWith\(path\.resolve\(process\.cwd\(\)\)\)/);
    expect(script).toMatch(/spawnSync\([\s\S]*'--verify', prov/);
    const lib = readFileSync(join(process.cwd(), 'src/lib/billing/revoke-app-tier-on-cancel.ts'), 'utf8');
    expect(lib).not.toMatch(/console\.error\([^)]*\$\{email\}/);
  });
});

