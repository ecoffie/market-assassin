import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { MINDY_APP_PRODUCT, endAppAccessIfNoOtherSource } from './app-subscription-end';
import {
  MEMBERSHIP_GRANT_ACTOR, MEMBERSHIP_PRO_GRANDFATHER_CUTOFF, claimMembershipWelcome, membershipGrandfatherStatus,
  membershipWelcomeKey, planMembershipProCredits, planMembershipProEnd, planMembershipProGrant, readProState,
  type MembershipEndDeps,
} from './membership-pro';

const MEMBER = 'prod_TaiXlKb350EIQs';
const MEMBER_ALT = 'prod_TMUmxKTtooTx6C';
function sub(id: string, product: string, status = 'active', created?: number): Stripe.Subscription {
  return { id, status, created, metadata: {}, items: { data: [{ price: { id: `price_${id}`, product, unit_amount: 9900 } }] } } as unknown as Stripe.Subscription;
}
// Fixed instants around the owner's cutoff (2026-12-04T00:00:00Z), in Stripe's unix seconds.
const BEFORE_CUTOFF = Date.parse('2026-03-15T10:00:00Z') / 1000;
const AT_CUTOFF = Date.parse('2026-12-04T00:00:00Z') / 1000;
const AFTER_CUTOFF = Date.parse('2027-01-10T10:00:00Z') / 1000;
function deps(over: Partial<MembershipEndDeps> = {}): MembershipEndDeps {
  return {
    listSubscriptionsForEmail: vi.fn().mockResolvedValue([]),
    listPurchases: vi.fn().mockResolvedValue([]),
    isAdvocate: () => false,
    lastAccessGrant: vi.fn().mockResolvedValue({ actor: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'pro' }),
    ...over,
  };
}

describe('planMembershipProGrant', () => {
  const base = { email: 'm@x.com', isMembership: true, grandfather: 'grandfathered' as const, amountPaidCents: 9900, subStatus: 'active' };
  it('grants Pro on a paid membership invoice to someone known to be below Pro', () => {
    expect(planMembershipProGrant({ ...base, proState: 'below_pro' })).toEqual({ action: 'grant' });
  });
  it('leaves anyone who already has Pro (or above) as they are', () => {
    expect(planMembershipProGrant({ ...base, proState: 'pro' })).toEqual({ action: 'skip', reason: 'already_pro' });
  });
  it('NEVER grants when the current state is unknown (review on #2881: unknown is not free)', () => {
    expect(planMembershipProGrant({ ...base, proState: 'unknown' })).toEqual({ action: 'skip', reason: 'status_unknown' });
  });
  it('NEVER grants on a late or replayed paid invoice once the membership has ended (re-review on #2881)', () => {
    for (const subStatus of ['canceled', 'unpaid', 'incomplete_expired', 'past_due', 'incomplete', 'paused']) {
      expect(planMembershipProGrant({ ...base, subStatus, proState: 'below_pro' })).toEqual({ action: 'skip', reason: 'sub_not_live' });
    }
    expect(planMembershipProGrant({ ...base, subStatus: 'trialing', proState: 'below_pro' })).toEqual({ action: 'grant' });
  });
  it('skips non-membership, unpaid and no-email invoices', () => {
    expect(planMembershipProGrant({ ...base, isMembership: false, proState: 'below_pro' }).action).toBe('skip');
    expect(planMembershipProGrant({ ...base, amountPaidCents: 0, proState: 'below_pro' }).action).toBe('skip');
    expect(planMembershipProGrant({ ...base, email: null, proState: 'below_pro' }).action).toBe('skip');
  });
});

describe('readProState', () => {
  const ok = (profile: unknown, kvv: unknown) => ({ readProfile: vi.fn().mockResolvedValue(profile), readBriefingsKv: vi.fn().mockResolvedValue(kvv) });
  it('is pro when either the profile flag or the KV gate says so', async () => {
    expect(await readProState('m@x.com', ok({ access_briefings: true }, null))).toBe('pro');
    expect(await readProState('m@x.com', ok({ access_team: true }, null))).toBe('pro');
    expect(await readProState('m@x.com', ok(null, 'true'))).toBe('pro');
  });
  it('is below_pro only when BOTH reads succeed and neither shows Pro', async () => {
    expect(await readProState('m@x.com', ok({ access_briefings: false, access_team: false }, null))).toBe('below_pro');
    expect(await readProState('m@x.com', ok(null, null))).toBe('below_pro');
  });
  it('is unknown when a read fails (a profile-read blip must not grant)', async () => {
    const profileFails = { readProfile: vi.fn().mockRejectedValue(new Error('pg down')), readBriefingsKv: vi.fn().mockResolvedValue(null) };
    expect(await readProState('m@x.com', profileFails)).toBe('unknown');
    const kvFails = { readProfile: vi.fn().mockResolvedValue(null), readBriefingsKv: vi.fn().mockRejectedValue(new Error('kv down')) };
    expect(await readProState('m@x.com', kvFails)).toBe('unknown');
    expect(planMembershipProGrant({ email: 'm@x.com', isMembership: true, grandfather: 'grandfathered' as const, amountPaidCents: 9900, subStatus: 'active', proState: await readProState('m@x.com', profileFails) }).action).toBe('skip');
  });
  it('a failed read on one side still says pro when the other side proves it', async () => {
    const r = { readProfile: vi.fn().mockRejectedValue(new Error('pg down')), readBriefingsKv: vi.fn().mockResolvedValue('true') };
    expect(await readProState('m@x.com', r)).toBe('pro');
  });
});

describe('planMembershipProEnd', () => {
  it('revokes when the membership ended and this link made the last Pro grant', async () => {
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), deps())).toEqual({ action: 'revoke' });
  });
  it('does nothing while the membership is only past_due, or for other products', async () => {
    expect((await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'past_due'), deps())).action).toBe('not_applicable');
    expect((await planMembershipProEnd('m@x.com', sub('sub_a', MINDY_APP_PRODUCT, 'canceled'), deps())).action).toBe('not_applicable');
  });
  it('keeps Pro when a person granted it (comp, ambassador, staff)', async () => {
    const d = deps({ lastAccessGrant: vi.fn().mockResolvedValue({ actor: 'admin@command-center', action: 'grant', tier: 'pro' }) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), d)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
    const none = deps({ lastAccessGrant: vi.fn().mockResolvedValue(null) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), none)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
  });
  it('keeps access when staff granted Team after the link granted Pro (re-review on #2881)', async () => {
    const team = deps({ lastAccessGrant: vi.fn().mockResolvedValue({ actor: 'admin@command-center', action: 'grant', tier: 'team' }) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), team)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
    // Even a Team row written by the link's actor is not a link Pro grant: never revoke on it.
    const linkTeam = deps({ lastAccessGrant: vi.fn().mockResolvedValue({ actor: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'team' }) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), linkTeam)).toEqual({ action: 'kept', keep: 'granted_elsewhere' });
  });
  it('keeps Pro while another membership or a Mindy subscription is live', async () => {
    const other = deps({ listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_m2', MEMBER_ALT, 'active')]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), other)).toEqual({ action: 'kept', keep: 'other_live_subscription' });
    const app = deps({ listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_a', MINDY_APP_PRODUCT, 'trialing')]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), app)).toEqual({ action: 'kept', keep: 'other_live_subscription' });
  });
  it('keeps Pro for a lifetime purchase or an advocate', async () => {
    const life = deps({ listPurchases: vi.fn().mockResolvedValue([{ product_id: 'briefings_lifetime', product_name: null }]) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), life)).toEqual({ action: 'kept', keep: 'lifetime_purchase' });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), deps({ isAdvocate: () => true }))).toEqual({ action: 'kept', keep: 'advocate' });
    // registry unavailable: kept (check_failed), never revoked
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), deps({ isAdvocate: () => null }))).toEqual({ action: 'kept', keep: 'check_failed', detail: 'advocate registry unavailable' });
  });
  it('keeps Pro on any lookup error (fail safe)', async () => {
    const d = deps({ lastAccessGrant: vi.fn().mockRejectedValue(new Error('db down')) });
    expect(await planMembershipProEnd('m@x.com', sub('sub_m', MEMBER, 'canceled'), d)).toMatchObject({ action: 'kept', keep: 'check_failed' });
  });
});

describe('a Mindy subscription ending while the membership is live', () => {
  it('keeps Pro (the membership is its own Pro source)', async () => {
    const revokePro = vi.fn();
    const r = await endAppAccessIfNoOtherSource('m@x.com', sub('sub_a', MINDY_APP_PRODUCT, 'canceled'), {
      listSubscriptionsForEmail: vi.fn().mockResolvedValue([sub('sub_m', MEMBER, 'active')]),
      listPurchases: vi.fn().mockResolvedValue([]),
      isAdvocate: () => false,
      revokePro,
      revokeTeam: vi.fn().mockResolvedValue({ ok: true }),
    });
    expect(r).toMatchObject({ action: 'kept', keep: 'live_membership', revokedPro: false });
    expect(revokePro).not.toHaveBeenCalled();
  });
});

describe('full Pro package (owner decision 2026-12-04): credits + one welcome', () => {
  const base = { email: 'm@x.com', isMembership: true, grandfather: 'grandfathered' as const, amountPaidCents: 9900, subStatus: 'active' };
  // KV SET NX stand-in: 'OK' on the first set of a key, null after.
  function nxStore() {
    const keys = new Set<string>();
    return { keys, setNx: vi.fn(async (k: string) => (keys.has(k) ? null : (keys.add(k), 'OK'))) };
  }

  it('a paid invoice on a live membership earns the monthly allowance whatever the Pro state (as $149 Pro)', () => {
    // planMembershipProCredits takes no Pro state at all: the month key, not the Pro state, stops a second grant.
    expect(planMembershipProCredits(base)).toEqual({ action: 'grant' });
    expect(planMembershipProCredits({ ...base, subStatus: 'trialing' })).toEqual({ action: 'grant' });
  });
  it('no allowance for an ended / past_due membership, an unpaid invoice, no email, or another product', () => {
    for (const subStatus of ['canceled', 'unpaid', 'incomplete_expired', 'past_due', 'incomplete', 'paused']) {
      expect(planMembershipProCredits({ ...base, subStatus })).toEqual({ action: 'skip', reason: 'sub_not_live' });
    }
    expect(planMembershipProCredits({ ...base, amountPaidCents: 0 })).toEqual({ action: 'skip', reason: 'not_paid' });
    expect(planMembershipProCredits({ ...base, email: null })).toEqual({ action: 'skip', reason: 'no_email' });
    expect(planMembershipProCredits({ ...base, isMembership: false })).toEqual({ action: 'skip', reason: 'not_membership' });
  });
  it('the welcome is claimed once per membership subscription; a replay gets no second email', async () => {
    const s = nxStore();
    expect(await claimMembershipWelcome('sub_m', s.setNx)).toBe(true);
    expect(await claimMembershipWelcome('sub_m', s.setNx)).toBe(false);
    expect([...s.keys]).toEqual([membershipWelcomeKey('sub_m')]);
  });
  it('a failed claim still sends (same rule as the trial onboarding emails)', async () => {
    expect(await claimMembershipWelcome('sub_m', vi.fn().mockRejectedValue(new Error('kv down')))).toBe(true);
  });
  it('sequence: first invoice grants Pro + welcome + credits; the renewal is already Pro: no grant, no email, credits by month key', async () => {
    const s = nxStore();
    const welcomes: string[] = [];
    async function onInvoice(proState: 'pro' | 'below_pro') {
      const d = planMembershipProGrant({ ...base, proState });
      if (d.action === 'grant' && await claimMembershipWelcome('sub_m', s.setNx)) welcomes.push('sent');
      return { access: d, credits: planMembershipProCredits(base) };
    }
    const first = await onInvoice('below_pro');
    expect(first).toEqual({ access: { action: 'grant' }, credits: { action: 'grant' } });
    const renewal = await onInvoice('pro');
    expect(renewal).toEqual({ access: { action: 'skip', reason: 'already_pro' }, credits: { action: 'grant' } });
    expect(welcomes).toEqual(['sent']);
  });
  it('someone already Pro (a $149 subscriber, a comp) gets no welcome from the membership', async () => {
    const s = nxStore();
    const d = planMembershipProGrant({ ...base, proState: 'pro' });
    if (d.action === 'grant') await claimMembershipWelcome('sub_m', s.setNx);
    expect(d.action).toBe('skip');
    expect(s.setNx).not.toHaveBeenCalled();
  });
});

describe('grandfathering only (owner correction 2026-12-04)', () => {
  // The rule reads only the subscription's created date, never the clock; frozen anyway so no test depends on today.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-04T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });
  const inv = (created: number | undefined, proState: 'below_pro' | 'pro' = 'below_pro') => {
    const s = sub('sub_m', MEMBER, 'active', created);
    const grandfather = membershipGrandfatherStatus(s);
    const common = { email: 'm@x.com', isMembership: true, grandfather, amountPaidCents: 9900, subStatus: s.status };
    return { grandfather, access: planMembershipProGrant({ ...common, proState }), credits: planMembershipProCredits(common) };
  };

  it('the cutoff is the owner\'s date, in one constant', () => {
    expect(MEMBERSHIP_PRO_GRANDFATHER_CUTOFF).toBe('2026-12-04T00:00:00Z');
  });
  it('a membership created before the cutoff gets full Pro (access + credits)', () => {
    expect(inv(BEFORE_CUTOFF)).toEqual({ grandfather: 'grandfathered', access: { action: 'grant' }, credits: { action: 'grant' } });
    expect(membershipGrandfatherStatus({ created: AT_CUTOFF - 1 })).toBe('grandfathered');
  });
  it('a membership created on or after the cutoff gets NO Pro and NO credits (so no welcome either)', async () => {
    for (const created of [AT_CUTOFF, AFTER_CUTOFF]) {
      const r = inv(created);
      expect(r.access).toEqual({ action: 'skip', reason: 'not_grandfathered' });
      expect(r.credits).toEqual({ action: 'skip', reason: 'not_grandfathered' });
      // The welcome is only ever claimed on an access 'grant', so it is never sent here.
      const setNx = vi.fn();
      if (r.access.action === 'grant') await claimMembershipWelcome('sub_m', setNx);
      expect(setNx).not.toHaveBeenCalled();
    }
  });
  it('an unreadable created date never grants (the webhook alerts ops on grandfather_unknown)', () => {
    for (const created of [undefined, 0, Number.NaN]) {
      const r = inv(created as number | undefined);
      expect(r.grandfather).toBe('unknown');
      expect(r.access).toEqual({ action: 'skip', reason: 'grandfather_unknown' });
      expect(r.credits).toEqual({ action: 'skip', reason: 'grandfather_unknown' });
    }
  });
  it('a former member who re-subscribes after the cutoff (new subscription id) gets nothing', () => {
    const resub = sub('sub_new', MEMBER, 'active', AFTER_CUTOFF);
    const g = membershipGrandfatherStatus(resub);
    const common = { email: 'm@x.com', isMembership: true, grandfather: g, amountPaidCents: 9900, subStatus: 'active' };
    expect(planMembershipProGrant({ ...common, proState: 'below_pro' })).toEqual({ action: 'skip', reason: 'not_grandfathered' });
    expect(planMembershipProCredits(common)).toEqual({ action: 'skip', reason: 'not_grandfathered' });
  });
  it('a new membership is not a Pro source in the keep checks; a grandfathered one still is', async () => {
    const d = (live: Stripe.Subscription) => deps({ listSubscriptionsForEmail: vi.fn().mockResolvedValue([live]) });
    const ended = sub('sub_old', MEMBER, 'canceled', BEFORE_CUTOFF);
    expect(await planMembershipProEnd('m@x.com', ended, d(sub('sub_new', MEMBER_ALT, 'active', AFTER_CUTOFF)))).toEqual({ action: 'revoke' });
    expect(await planMembershipProEnd('m@x.com', ended, d(sub('sub_gf', MEMBER_ALT, 'active', BEFORE_CUTOFF)))).toEqual({ action: 'kept', keep: 'other_live_subscription' });
    const appEnd = (live: Stripe.Subscription) => endAppAccessIfNoOtherSource('m@x.com', sub('sub_a', MINDY_APP_PRODUCT, 'canceled'), {
      listSubscriptionsForEmail: vi.fn().mockResolvedValue([live]),
      listPurchases: vi.fn().mockResolvedValue([]),
      isAdvocate: () => false,
      revokePro: vi.fn().mockResolvedValue({ ok: true, failures: [] }),
      revokeTeam: vi.fn().mockResolvedValue({ ok: true }),
    });
    expect(await appEnd(sub('sub_new', MEMBER, 'active', AFTER_CUTOFF))).toMatchObject({ revokedPro: true });
    expect(await appEnd(sub('sub_gf', MEMBER, 'active', BEFORE_CUTOFF))).toMatchObject({ action: 'kept', keep: 'live_membership' });
  });
});
