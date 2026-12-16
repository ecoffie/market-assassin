import { describe, it, expect } from 'vitest';
import {
  filterByProfileAgencies,
  hasResolvableProfileAgencies,
  matchProfileAgencies,
  normalizeOrgName,
} from './agency-match';

// Department / sub-tier strings are SAM's own spellings, copied from live notices.
describe('matchProfileAgencies — anchored identity, never substring', () => {
  it('NIST does not match "…ADMINISTRATION" (FDA, FHWA)', () => {
    expect(matchProfileAgencies(['NIST'], 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'FOOD AND DRUG ADMINISTRATION')).toEqual([]);
    expect(matchProfileAgencies(['NIST'], 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION')).toEqual([]);
  });

  it('NIST matches the National Institute of Standards and Technology', () => {
    expect(matchProfileAgencies(['NIST'], 'COMMERCE, DEPARTMENT OF', 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY')).toEqual(['NIST']);
  });

  it('VA matches "VETERANS AFFAIRS, DEPARTMENT OF"', () => {
    expect(matchProfileAgencies(['VA'], 'VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS AFFAIRS, DEPARTMENT OF')).toEqual(['VA']);
  });

  it('VA does not match the Navy ("na-VA-l") or anything else containing "va"', () => {
    expect(matchProfileAgencies(['VA'], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual([]);
    expect(matchProfileAgencies(['VA'], 'DEPT OF DEFENSE', 'NAVAL SEA SYSTEMS COMMAND')).toEqual([]);
  });

  it('State matches the Department of State, not "UNITED STATES …"', () => {
    expect(matchProfileAgencies(['State'], 'STATE, DEPARTMENT OF', 'STATE, DEPARTMENT OF')).toEqual(['State']);
    expect(matchProfileAgencies(['State'], 'AGRICULTURE, DEPARTMENT OF', 'UNITED STATES FOREST SERVICE')).toEqual([]);
  });

  it('a sub-agency matches its own sub-tier only; the parent matches all of its components', () => {
    expect(matchProfileAgencies(['Navy'], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual(['Navy']);
    expect(matchProfileAgencies(['Army'], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual([]);
    expect(matchProfileAgencies(['DOD'], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual(['DOD']);
    expect(matchProfileAgencies(['DOT'], 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION')).toEqual(['DOT']);
    expect(matchProfileAgencies(['FAA'], 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL HIGHWAY ADMINISTRATION')).toEqual([]);
    expect(matchProfileAgencies(['FAA'], 'TRANSPORTATION, DEPARTMENT OF', 'FEDERAL AVIATION ADMINISTRATION')).toEqual(['FAA']);
  });

  it('a spelled-out name matches its department', () => {
    expect(matchProfileAgencies(['Commerce'], 'COMMERCE, DEPARTMENT OF', 'US PATENT AND TRADEMARK OFFICE')).toEqual(['Commerce']);
  });

  it('an unknown term matches nothing rather than guessing', () => {
    expect(matchProfileAgencies(['ZZTOP'], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual([]);
    expect(matchProfileAgencies([], 'DEPT OF DEFENSE', 'DEPT OF THE NAVY')).toEqual([]);
  });
});

describe('normalizeOrgName', () => {
  it('strips the "Department of (the)" wrapper in both SAM spellings', () => {
    expect(normalizeOrgName('DEPT OF THE NAVY')).toBe('NAVY');
    expect(normalizeOrgName('Department of the Navy')).toBe('NAVY');
    expect(normalizeOrgName('COMMERCE, DEPARTMENT OF')).toBe('COMMERCE');
    expect(normalizeOrgName('INTERIOR, DEPARTMENT OF THE')).toBe('INTERIOR');
    expect(normalizeOrgName('TREASURY, DEPARTMENT OF THE')).toBe('TREASURY');
    expect(normalizeOrgName('Federal Railroad Administration (FRA)')).toBe('FEDERAL RAILROAD ADMINISTRATION');
  });
});

describe('parenthetical department names and filterByProfileAgencies', () => {
  it('matches "Department of the Interior (DOI)" and "Department of the Treasury" against SAM trailing-THE spellings', () => {
    expect(
      matchProfileAgencies(['Department of the Interior (DOI)'], 'INTERIOR, DEPARTMENT OF THE', 'NATIONAL PARK SERVICE'),
    ).toEqual(['Department of the Interior (DOI)']);
    expect(
      matchProfileAgencies(['Department of the Treasury'], 'TREASURY, DEPARTMENT OF THE', 'INTERNAL REVENUE SERVICE'),
    ).toEqual(['Department of the Treasury']);
  });

  it('matches parenthetical cabinet names across sub-agencies without leaking into non-target departments', () => {
    const fedciv = [
      'Department of Health and Human Services (HHS)',
      'Department of Commerce (DOC)',
      'Department of Homeland Security (DHS)',
    ];
    expect(matchProfileAgencies(fedciv, 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', 'NATIONAL INSTITUTES OF HEALTH')).toEqual([
      'Department of Health and Human Services (HHS)',
    ]);
    expect(matchProfileAgencies(fedciv, 'DEPT OF DEFENSE', 'US SPECIAL OPERATIONS COMMAND (USSOCOM)')).toEqual([]);
    expect(matchProfileAgencies(fedciv, 'VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS AFFAIRS, DEPARTMENT OF')).toEqual([]);
  });

  it('filterByProfileAgencies drops non-target agencies when target agencies are configured', () => {
    const rows = [
      { id: '1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
      { id: '2', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' },
      { id: '3', department: 'VETERANS AFFAIRS, DEPARTMENT OF', subTier: '' },
      { id: '4', department: 'COMMERCE, DEPARTMENT OF', subTier: 'NOAA' },
    ];
    const filtered = filterByProfileAgencies(
      rows,
      ['HHS', 'Department of Commerce (DOC)'],
      (r) => ({ department: r.department, subTier: r.subTier }),
    );
    expect(filtered.applied).toBe(true);
    expect(filtered.droppedOffAgency).toBe(2);
    expect(filtered.rows.map((r) => r.id)).toEqual(['2', '4']);
  });

  it('passes through untouched when no resolvable agencies are configured', () => {
    const rows = [{ id: '1', department: 'DEPT OF DEFENSE', subTier: '' }];
    expect(hasResolvableProfileAgencies([])).toBe(false);
    expect(hasResolvableProfileAgencies(['ZZ'])).toBe(false);
    expect(filterByProfileAgencies(rows, [], (r) => r)).toEqual({ rows, droppedOffAgency: 0, applied: false });
    expect(filterByProfileAgencies(rows, ['ZZ'], (r) => r)).toEqual({ rows, droppedOffAgency: 0, applied: false });
  });
});
