/**
 * Plan label: a seat in an ACTIVE pooled Team subscription reads "Team", even when the
 * user_profiles.access_team flag is missing (invited members never get it; a buyer whose flag
 * write failed read as "Pro" with "Monthly MCP credits: not included").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let tier = 'none';
let level = 'free';
let payerKind = 'personal';
let payerThrows = false;

vi.mock('@/lib/api-auth', () => ({ verifyMIAccess: vi.fn(async () => ({ tier })) }));
vi.mock('@/lib/access/resolve-access', () => ({ resolveAccess: vi.fn(async () => ({ level })) }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: vi.fn() }));
vi.mock('@/lib/mcp/payer', () => ({
  resolvePayer: vi.fn(async () => { if (payerThrows) throw new Error('down'); return { kind: payerKind }; }),
}));

import { resolvePlan, planLabelFor } from './current-plan';

beforeEach(() => { tier = 'none'; level = 'free'; payerKind = 'personal'; payerThrows = false; });

describe('resolvePlan', () => {
  it('Pro by flags + an active Team pool seat → team', async () => {
    tier = 'pro'; level = 'pro'; payerKind = 'pool';
    expect(await resolvePlan('owner@example.com')).toBe('team');
  });
  it('an invited member with no flags at all → team', async () => {
    payerKind = 'pool';
    expect(await resolvePlan('member@example.com')).toBe('team');
  });
  it('ambiguous / unfunded Team seats still read Team (the membership is established)', async () => {
    tier = 'pro';
    for (const k of ['selection_required', 'pool_unavailable']) {
      payerKind = k;
      expect(await resolvePlan('m@example.com')).toBe('team');
    }
  });
  it('no Team seat, or a failed lookup, keeps the flag-based answer', async () => {
    tier = 'pro'; level = 'pro';
    expect(await resolvePlan('pro@example.com')).toBe('pro');
    payerKind = 'unavailable';
    expect(await resolvePlan('pro@example.com')).toBe('pro');
    payerThrows = true;
    expect(await resolvePlan('pro@example.com')).toBe('pro');
    tier = 'none'; level = 'free'; payerThrows = false; payerKind = 'personal';
    expect(await resolvePlan('free@example.com')).toBe('free');
  });
  it('never lowers Enterprise', async () => {
    tier = 'enterprise'; payerKind = 'pool';
    expect(await resolvePlan('e@example.com')).toBe('enterprise');
  });
});

describe('planLabelFor', () => {
  it('Team shows its seat count when known', () => {
    expect(planLabelFor('team', 2)).toBe('Team (2 seats)');
    expect(planLabelFor('team', null)).toBe('Team');
    expect(planLabelFor('pro', 2)).toBe('Pro');
  });
});
