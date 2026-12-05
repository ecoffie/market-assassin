/**
 * Incumbent identity (2026-12-05): primes match a row only by agency IDENTITY (normalized equality, then
 * an explicit alias table). No substring matching: "STATE" is not inside "United States Coast Guard",
 * "ENERGY" is not FERC, and the bare "DEPARTMENT OF" fragment identifies nothing.
 */
import { describe, it, expect } from 'vitest';
import { matchedPrimesForRow, agencyIdentity } from './prime-match';
import { getAllPrimeContractors } from '@/lib/utils/prime-contractors';

const primes = [
  { name: 'Energy Prime', agencies: ['ENERGY'], totalContractValue: 300 },
  { name: 'Generic Prime', agencies: ['DEPARTMENT OF'], totalContractValue: 999 },
  { name: 'Army Prime', agencies: ['DEPT OF THE ARMY'], totalContractValue: 500 },
  { name: 'Corps Prime', agencies: ['U.S. ARMY CORPS OF ENGINEERS'], totalContractValue: 400 },
  { name: 'State Prime', agencies: ['STATE'], totalContractValue: 800 },
  { name: 'Guard Prime', agencies: ['U.S. COAST GUARD'], totalContractValue: 200 },
  { name: 'DoD Prime', agencies: ['DOD'], totalContractValue: 100 },
];

describe('agencyIdentity', () => {
  it('normalizes spellings and applies the alias table', () => {
    expect(agencyIdentity('DEPT OF THE ARMY')).toBe(agencyIdentity('Department of the Army'));
    expect(agencyIdentity('ARMY')).toBe(agencyIdentity('Department of the Army'));
    expect(agencyIdentity('DOD')).toBe(agencyIdentity('Department of Defense'));
    expect(agencyIdentity('DHS')).toBe(agencyIdentity('Department of Homeland Security'));
    expect(agencyIdentity('VA')).toBe(agencyIdentity('Department of Veterans Affairs'));
    expect(agencyIdentity('United States Coast Guard')).toBe(agencyIdentity('U.S. COAST GUARD'));
    expect(agencyIdentity('DEFENSE HEALTH AGENCY (DHA)')).toBe(agencyIdentity('Defense Health Agency'));
    expect(agencyIdentity('DEPARTMENT OF')).toBe('');
  });
});

describe('matchedPrimesForRow', () => {
  it('an Army row matches primes listed as "DEPT OF THE ARMY" (sub_agency); Corps of Engineers is not folded in', () => {
    const out = matchedPrimesForRow({ subAgency: 'Department of the Army', parentAgency: 'Department of Defense' }, primes);
    expect(out).toEqual([{ name: 'Army Prime', contractCount: undefined, totalValue: 500, matched_level: 'sub_agency', matched_name: 'Department of the Army' }]);
  });

  it('the Coast Guard does NOT get State Department primes (no "STATE" inside "United States")', () => {
    const out = matchedPrimesForRow({ subAgency: 'United States Coast Guard', parentAgency: 'Department of Homeland Security' }, primes);
    expect(out.map((p) => p.name)).toEqual(['Guard Prime']);
  });

  it('FERC: no sub_agency match; department via the parent only through an identity match', () => {
    const out = matchedPrimesForRow({ subAgency: 'Federal Energy Regulatory Commission', parentAgency: 'Department of Energy' }, primes);
    expect(out).toEqual([{ name: 'Energy Prime', contractCount: undefined, totalValue: 300, matched_level: 'department', matched_name: 'Department of Energy' }]);
    // Without a parent there is no identity match at all → no incumbents.
    expect(matchedPrimesForRow({ subAgency: 'Federal Energy Regulatory Commission', parentAgency: '' }, primes)).toEqual([]);
  });

  it('a department falls back through the alias table (DOD → Department of Defense)', () => {
    const out = matchedPrimesForRow({ subAgency: 'Defense Threat Reduction Agency', parentAgency: 'Department of Defense' }, primes);
    expect(out).toEqual([{ name: 'DoD Prime', contractCount: undefined, totalValue: 100, matched_level: 'department', matched_name: 'Department of Defense' }]);
  });

  it('"DEPARTMENT OF" matches nothing; an unknown agency gets no incumbents', () => {
    expect(matchedPrimesForRow({ subAgency: 'Department of Nothing', parentAgency: '' }, primes)).toEqual([]);
  });

  it('on the real prime database: Army rows match, the Coast Guard gets no State primes', () => {
    const real = getAllPrimeContractors();
    const army = matchedPrimesForRow({ subAgency: 'Department of the Army', parentAgency: 'Department of Defense' }, real);
    expect(army.length).toBeGreaterThan(0);
    expect(army.every((p) => p.matched_level === 'sub_agency')).toBe(true);
    const statePrimes = new Set(real.filter((p) => p.agencies?.includes('STATE') && !p.agencies.some((a) => agencyIdentity(a) === agencyIdentity('U.S. Coast Guard'))).map((p) => p.name));
    const guard = matchedPrimesForRow({ subAgency: 'U.S. Coast Guard', parentAgency: 'Department of Homeland Security' }, real);
    expect(guard.some((p) => statePrimes.has(p.name))).toBe(false);
  });
});
