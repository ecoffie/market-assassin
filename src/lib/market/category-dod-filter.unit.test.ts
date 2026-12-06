import { describe, it, expect } from 'vitest';
import { excludeDodRows, isDodCategoryRow } from './category-dod-filter';

describe('isDodCategoryRow — measured spending_by_category shapes', () => {
  it('DoD sub-agencies are identified by their parent, even when the name does not say Defense', () => {
    expect(isDodCategoryRow({ name: 'USTRANSCOM', code: null, agency_abbreviation: 'DOD', agency_slug: 'department-of-defense' })).toBe(true);
    expect(isDodCategoryRow({ name: 'Department of the Army', code: 'USA', agency_name: 'Department of Defense' })).toBe(true);
  });
  it('the department row itself', () => {
    expect(isDodCategoryRow({ name: 'Department of Defense', code: 'DOD', agency_slug: 'department-of-defense' })).toBe(true);
  });
  it('civilian rows are kept', () => {
    expect(isDodCategoryRow({ name: 'Forest Service', agency_abbreviation: 'USDA', agency_slug: 'department-of-agriculture' })).toBe(false);
    expect(isDodCategoryRow({ name: 'Department of Energy', code: 'DOE', agency_slug: 'department-of-energy' })).toBe(false);
  });
  it('excludeDodRows only filters when asked', () => {
    const rows = [{ name: 'USTRANSCOM', agency_abbreviation: 'DOD' }, { name: 'Forest Service', agency_abbreviation: 'USDA' }];
    expect(excludeDodRows(rows, true).map((r) => r.name)).toEqual(['Forest Service']);
    expect(excludeDodRows(rows, false)).toHaveLength(2);
  });
});
