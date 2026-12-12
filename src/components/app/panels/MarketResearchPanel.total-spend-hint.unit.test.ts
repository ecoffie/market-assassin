/**
 * Drawer Total Spending copy (2026-12-05): name the server-derived scope, never assume NAICS, and promise
 * "saved if you track it" only when the server says the row's signed snapshot carries that total.
 */
import { describe, it, expect } from 'vitest';
import { totalSpendingHint, displayTotalSpending } from './MarketResearchPanel';

describe('totalSpendingHint', () => {
  it('an authoritative rollup is "all contracts" in the server scope label (keyword / PSC / NAICS)', () => {
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_category', spend_scope_label: 'keyword "trucking"', snapshot_has_total: false }))
      .toBe('All contracts in keyword "trucking" (no set-aside filter)');
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_category', spend_scope_label: 'PSC 1385, 1386 (from term "EOD")' }))
      .toBe('All contracts in PSC 1385, 1386 (from term "EOD") (no set-aside filter)');
  });
  it('an office or a sampled rollup with an award sample is described as sampled, never "all contracts"', () => {
    expect(totalSpendingHint({ totalSpendingBasis: 'office_sampled', spend_scope_label: 'NAICS 484230' }))
      .toBe('Sampled from awards in NAICS 484230, not a complete total');
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_sampled', sampledTotalSpending: 1_500_000, spend_scope_label: 'NAICS 484230' }))
      .toBe('Sampled from awards in NAICS 484230, not a complete total');
  });
  it('an unverified total (missing basis) or unsampled agency_sampled row is never labeled as sampled', () => {
    const unverified = totalSpendingHint({ totalSpendingBasis: undefined, totalSpending: 900e6, spend_scope_label: 'NAICS 484230' });
    expect(unverified).toBe('Unverified total in NAICS 484230');
    expect(unverified).not.toMatch(/Sampled from awards|All contracts/);

    const unsampled = totalSpendingHint({ totalSpendingBasis: 'agency_sampled', spend_scope_label: 'NAICS 484230' });
    expect(unsampled).toBe('Not established for this buyer in NAICS 484230');
    expect(unsampled).not.toMatch(/Sampled from awards|All contracts/);
  });
  it('promises saving only when the snapshot carries the total', () => {
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_category', spend_scope_label: 'NAICS 484230', snapshot_has_total: true }))
      .toBe('All contracts in NAICS 484230 (no set-aside filter). This is the total saved if you track it.');
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_category', spend_scope_label: 'NAICS 484230', snapshot_has_total: false })).not.toMatch(/saved/);
  });
  it('no scope label → generic market wording, not "your NAICS"', () => {
    expect(totalSpendingHint({ totalSpendingBasis: 'agency_category' })).toBe('All contracts in this market (no set-aside filter)');
  });
});

describe('displayTotalSpending', () => {
  it('a rollup shows its tier amount; otherwise the existing figure', () => {
    expect(displayTotalSpending({ totalSpending: 900e6, savedTotalSpending: 41.8e6 })).toBe(41.8e6);
    expect(displayTotalSpending({ totalSpending: 900e6, savedTotalSpending: null })).toBe(900e6);
  });
});
