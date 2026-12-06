import { describe, it, expect } from 'vitest';
import { teamPoolCreditsLine } from './team-pool-copy';
import { pooledOrgOverridesForPriceIds, MINDY_DAY_ANNUAL_PRICE_IDS, TEAM_SEAT_MONTHLY_PRICE_IDS } from './team-seat-plans';

const pool = { orgName: 'Acme team', seats: 2, monthlyCredits: 3000, thisMonthCredits: null, balance: 3000 };

describe('teamPoolCreditsLine', () => {
  it('states the shared allowance and seat count', () => {
    expect(teamPoolCreditsLine(pool)).toBe('Monthly MCP credits: 3,000 a month, shared by your team across 2 seats.');
  });
  it('a Mindy Day doubled month shows the granted amount and the normal one', () => {
    expect(teamPoolCreditsLine({ ...pool, thisMonthCredits: 6000 })).toBe(
      'Monthly MCP credits: 6,000 a month, shared by your team across 2 seats (includes your Mindy Day bonus; normally 3,000).',
    );
  });
  it('unknown allowance renders no line, never "0"', () => {
    expect(teamPoolCreditsLine({ ...pool, monthlyCredits: null })).toBeNull();
    expect(teamPoolCreditsLine({ ...pool, monthlyCredits: 0 })).toBeNull();
  });
});

describe('pooledOrgOverridesForPriceIds (checkout.session.completed provisioning)', () => {
  it('a Mindy Day 2-seat yearly price provisions 2 seats + 3,000 shared credits, not the 5-seat Team default', () => {
    expect(pooledOrgOverridesForPriceIds([MINDY_DAY_ANNUAL_PRICE_IDS[2]])).toEqual({ seatLimit: 2, monthlyCredits: 3000 });
    expect(pooledOrgOverridesForPriceIds([undefined, TEAM_SEAT_MONTHLY_PRICE_IDS[4]])).toEqual({ seatLimit: 4, monthlyCredits: 6000 });
  });
  it('classic Team and unknown prices keep the defaults (no overrides)', () => {
    expect(pooledOrgOverridesForPriceIds(['price_1TZxcAK5zyiZ50PBzhQJ1Pk8', null])).toEqual({});
  });
});
