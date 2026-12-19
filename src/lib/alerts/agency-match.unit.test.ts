import { describe, it, expect, vi } from 'vitest';
import {
  compileProfileAgencies,
  filterByProfileAgencies,
  hasResolvableProfileAgencies,
  matchProfileAgencies,
  normalizeOrgName,
  profileAgencyIdentity,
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

  it('filterByProfileAgencies drops non-target agencies when target agencies are user_confirmed', () => {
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
      { agenciesSource: 'user_confirmed' },
    );
    expect(filtered.applied).toBe(true);
    expect(filtered.droppedOffAgency).toBe(2);
    expect(filtered.rows.map((r) => r.id)).toEqual(['2', '4']);
  });

  it('passes through untouched when empty list or no resolvable agencies are configured', () => {
    const rows = [{ id: '1', department: 'DEPT OF DEFENSE', subTier: '' }];
    expect(hasResolvableProfileAgencies([], { agenciesSource: 'user_confirmed' })).toBe(false);
    expect(hasResolvableProfileAgencies(['ZZ'], { agenciesSource: 'user_confirmed' })).toBe(false);
    expect(filterByProfileAgencies(rows, [], (r) => r, { agenciesSource: 'user_confirmed' })).toMatchObject({
      rows,
      droppedOffAgency: 0,
      applied: false,
      reason: 'empty',
    });
    expect(filterByProfileAgencies(rows, ['ZZ'], (r) => r, { agenciesSource: 'user_confirmed' })).toMatchObject({
      rows,
      droppedOffAgency: 0,
      applied: false,
      reason: 'all_unresolvable',
      unresolvedTerms: ['ZZ'],
    });
  });

  it('auto-seeded lists do NOT apply the hard filter (keep today soft-boost behavior)', () => {
    const rows = [
      { id: '1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
      { id: '2', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' },
    ];
    expect(hasResolvableProfileAgencies(['HHS'], { agenciesSource: 'auto_seeded' })).toBe(false);
    expect(compileProfileAgencies(['HHS'], { agenciesSource: 'auto_seeded' })).toMatchObject({
      applied: false,
      reason: 'auto_seeded',
    });
    const res = filterByProfileAgencies(rows, ['HHS'], (r) => r, { agenciesSource: 'auto_seeded' });
    expect(res.applied).toBe(false);
    expect(res.reason).toBe('auto_seeded');
    expect(res.droppedOffAgency).toBe(0);
    expect(res.rows.map((r) => r.id)).toEqual(['1', '2']);
  });

  it('only user_confirmed applies the hard filter; null and undefined provenance do NOT enforce', () => {
    expect(compileProfileAgencies(['HHS'], { agenciesSource: null })).toMatchObject({
      applied: false,
      reason: 'not_user_confirmed',
    });
    expect(compileProfileAgencies(['HHS'], { agenciesSource: undefined })).toMatchObject({
      applied: false,
      reason: 'not_user_confirmed',
    });
    expect(compileProfileAgencies(['HHS'])).toMatchObject({
      applied: false,
      reason: 'not_user_confirmed',
    });
    expect(compileProfileAgencies(['HHS'], { agenciesSource: 'user_confirmed' })).toMatchObject({
      applied: true,
      reason: 'applied',
    });

    const rows = [
      { id: '1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
      { id: '2', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' },
    ];
    for (const source of [null, undefined] as const) {
      const res = filterByProfileAgencies(rows, ['HHS'], (r) => r, { agenciesSource: source });
      expect(res.applied).toBe(false);
      expect(res.reason).toBe('not_user_confirmed');
      expect(res.rows.map((r) => r.id)).toEqual(['1', '2']);
      expect(res.droppedOffAgency).toBe(0);
    }

    const confirmed = filterByProfileAgencies(rows, ['HHS'], (r) => r, { agenciesSource: 'user_confirmed' });
    expect(confirmed.applied).toBe(true);
    expect(confirmed.reason).toBe('applied');
    expect(confirmed.rows.map((r) => r.id)).toEqual(['2']);
    expect(confirmed.droppedOffAgency).toBe(1);
  });

  it('all-typo / free-text junk list does not count as a filter, falls back to unfiltered, and logs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const junk = ['IT services', 'Federal Civilian', 'Dept of Typo'];
      for (const term of junk) {
        expect(profileAgencyIdentity(term).resolved).toBe(false);
      }
      expect(hasResolvableProfileAgencies(junk, { agenciesSource: 'user_confirmed' })).toBe(false);

      const rows = [
        { id: '1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
        { id: '2', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' },
      ];
      const res = filterByProfileAgencies(rows, junk, (r) => r, {
        agenciesSource: 'user_confirmed',
        logContext: 'unit-test',
      });
      expect(res.applied).toBe(false);
      expect(res.reason).toBe('all_unresolvable');
      expect(res.droppedOffAgency).toBe(0);
      expect(res.rows.map((r) => r.id)).toEqual(['1', '2']);
      expect(res.unresolvedTerms).toEqual(junk);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain('falling back to unfiltered results');
    } finally {
      warn.mockRestore();
    }
  });

  it('mixed typo + real list filters strictly on the real agencies and ignores typos', () => {
    const rows = [
      { id: '1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
      { id: '2', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NATIONAL INSTITUTES OF HEALTH' },
      { id: '3', department: 'VETERANS AFFAIRS, DEPARTMENT OF', subTier: '' },
    ];
    const res = filterByProfileAgencies(
      rows,
      ['IT services', 'HHS', 'Federal Civilian'],
      (r) => r,
      { agenciesSource: 'user_confirmed' },
    );
    expect(res.applied).toBe(true);
    expect(res.reason).toBe('applied');
    expect(res.rows.map((r) => r.id)).toEqual(['2']);
    expect(res.droppedOffAgency).toBe(2);
    expect(res.unresolvedTerms).toEqual(['IT services', 'Federal Civilian']);
  });

  it('recognizes spelled-out sub-agencies and rolls up sub-agency-only buyer strings to parent toptier profiles', () => {
    expect(profileAgencyIdentity('National Institutes of Health').resolved).toBe(true);
    expect(profileAgencyIdentity('Naval Sea Systems Command').resolved).toBe(true);
    expect(profileAgencyIdentity('Department of the Navy').resolved).toBe(true);
    expect(profileAgencyIdentity('Federal Aviation Administration').resolved).toBe(true);

    // Sub-agency-only buyer strings (e.g. weekly opportunities / grants) match toptier-only profiles
    expect(matchProfileAgencies(['HHS'], 'NATIONAL INSTITUTES OF HEALTH', null)).toEqual(['HHS']);
    expect(matchProfileAgencies(['Department of Defense'], 'NAVAL SEA SYSTEMS COMMAND', null)).toEqual(['Department of Defense']);
    // Sub-agency profile stays scoped to that sub-agency (Army still does NOT match Navy)
    expect(matchProfileAgencies(['Army'], 'NAVAL SEA SYSTEMS COMMAND', null)).toEqual([]);
  });
});
