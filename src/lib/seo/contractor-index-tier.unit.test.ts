import { describe, it, expect } from 'vitest';
import { contractorIndexable, CONTRACTOR_INDEX_MIN_OBLIGATED, CONTRACTOR_TABS_INDEXABLE } from './contractor-index-tier';

describe('contractor index tier', () => {
  it('indexes only contractors at or above the spend floor', () => {
    expect(contractorIndexable(CONTRACTOR_INDEX_MIN_OBLIGATED, 10)).toBe(true);
    expect(contractorIndexable(CONTRACTOR_INDEX_MIN_OBLIGATED - 1, 10)).toBe(false);
  });
  // The floor itself, in dollars (Eric, 2026-12-26). The case above follows the constant, so it cannot catch a wrong amount.
  it.each([
    ['$52M and 1,884 awards is indexable', 52_000_000, 1884, true],
    ['$500M and 10 awards stays indexable', 500_000_000, 10, true],
    ['$9M and 10 awards is not', 9_000_000, 10, false],
    ['$5B and 1 award is not', 5_000_000_000, 1, false],
  ])('%s', (_case, totalObligated, awardCount, expected) => {
    expect(contractorIndexable(totalObligated, awardCount)).toBe(expected);
  });
  it('keeps the old thin gate underneath (single award never indexed)', () => {
    expect(contractorIndexable(5e9, 1)).toBe(false);
  });
  it('unknown spend is not indexable', () => {
    expect(contractorIndexable(null, null)).toBe(false);
  });
  it('tabs are never offered to Google', () => {
    expect(CONTRACTOR_TABS_INDEXABLE).toBe(false);
  });
});
