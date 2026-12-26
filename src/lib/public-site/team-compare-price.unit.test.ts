import { afterEach, describe, expect, it, vi } from 'vitest';
import { teamSeatPlan } from '@/lib/billing/team-seat-plans';
import { teamComparePrice } from './team-compare-price';

describe('teamComparePrice', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is the 2-user billing plan with the seat picker on, as in production', () => {
    vi.stubEnv('NEXT_PUBLIC_TEAM_SEAT_PRICING', 'on');
    const usd = teamSeatPlan(2)!.monthlyUsd;
    expect(teamComparePrice()).toEqual({ usd, text: `Team from $${usd}/mo for 2 users` });
  });

  it('is the old $499 Team with the seat picker off, like /pricing', () => {
    vi.stubEnv('NEXT_PUBLIC_TEAM_SEAT_PRICING', '');
    expect(teamComparePrice()).toEqual({ usd: 499, text: 'Team $499/mo' });
  });
});
