import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api-auth', () => ({ getStaffRole: (e: string) => (e === 'staff@example.com' ? 'admin' : 'none') }));
vi.mock('@/lib/mindy/advocate-accounts', () => ({ isAdvocateAccount: (e: string) => e === 'advocate@example.com' }));
vi.mock('@/lib/briefings/access', () => ({ revokeBriefingsAccess: vi.fn() }));

const { appSubVerdict, planHash, revokeBlockReason } = await import('./revoke-app-tier-on-cancel');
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
