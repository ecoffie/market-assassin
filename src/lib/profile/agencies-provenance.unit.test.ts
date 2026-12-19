import { describe, it, expect } from 'vitest';
import {
  agenciesSourceForUserWrite,
  isAutoSeededAgencies,
  shouldEnforceAgencyFilter,
} from './agencies-provenance';

describe('agencies-provenance', () => {
  it('enforces hard filtering ONLY on user_confirmed; NULL, undefined, and auto_seeded stay soft-boost', () => {
    expect(shouldEnforceAgencyFilter('user_confirmed')).toBe(true);
    expect(shouldEnforceAgencyFilter(null)).toBe(false);
    expect(shouldEnforceAgencyFilter(undefined)).toBe(false);
    expect(shouldEnforceAgencyFilter('auto_seeded')).toBe(false);
    expect(isAutoSeededAgencies('auto_seeded')).toBe(true);
    expect(isAutoSeededAgencies('user_confirmed')).toBe(false);
    expect(isAutoSeededAgencies(null)).toBe(false);
  });

  it('records user_confirmed only when the user actually changes agencies to a non-empty list', () => {
    expect(agenciesSourceForUserWrite(['HHS', 'DHS'], [])).toBe('user_confirmed');
    expect(agenciesSourceForUserWrite(['HHS', 'DHS'], ['Department of Defense'])).toBe('user_confirmed');
    expect(agenciesSourceForUserWrite(['HHS'], undefined)).toBe('user_confirmed');
  });

  it('leaves provenance untouched (undefined) when an unrelated save re-sends the unchanged list', () => {
    expect(agenciesSourceForUserWrite(['Navy', 'Army'], ['army', 'NAVY'])).toBeUndefined();
    expect(agenciesSourceForUserWrite([], [])).toBeUndefined();
  });

  it('clears provenance to null when the user clears their agency list', () => {
    expect(agenciesSourceForUserWrite([], ['HHS'])).toBeNull();
  });
});
