/**
 * Incumbent identity (2026-12-05): label what the prime list ACTUALLY matched. getPrimesByAgency's
 * substring rule makes a FERC row match "ENERGY" primes; those are Department of Energy primes, not FERC's.
 */
import { describe, it, expect } from 'vitest';
import { matchedPrimesForRow } from './prime-match';

const primes = [
  { name: 'Energy Prime A', agencies: ['ENERGY'], totalContractValue: 300 },
  { name: 'Generic Prime', agencies: ['DEPARTMENT OF'], totalContractValue: 999 },
  { name: 'Army Prime', agencies: ['DEPARTMENT OF THE ARMY'], totalContractValue: 500 },
  { name: 'Corps Prime', agencies: ['U.S. ARMY CORPS OF ENGINEERS'], totalContractValue: 400 },
];

describe('matchedPrimesForRow', () => {
  it('FERC (substring match on "ENERGY") is labelled as Department of Energy primes, level department', () => {
    const out = matchedPrimesForRow({ subAgency: 'Federal Energy Regulatory Commission', parentAgency: 'Department of Energy', name: 'FERC' }, primes);
    expect(out).toEqual([{ name: 'Energy Prime A', contractCount: undefined, totalValue: 300, matched_level: 'department', matched_name: 'Department of Energy' }]);
  });

  it('a broader string that is not the parent keeps the literal matched string, still department', () => {
    const out = matchedPrimesForRow({ subAgency: 'Federal Energy Regulatory Commission', parentAgency: '', name: 'FERC' }, primes);
    expect(out[0]).toMatchObject({ matched_level: 'department', matched_name: 'ENERGY' });
  });

  it('the sub-agency’s own identity is labelled sub_agency; the "DEPARTMENT OF" fragment is dropped', () => {
    const out = matchedPrimesForRow({ subAgency: 'Department of the Army', parentAgency: 'Department of Defense', name: 'x' }, primes);
    expect(out.map((p) => p.name)).not.toContain('Generic Prime');
    expect(out.find((p) => p.name === 'Army Prime')).toMatchObject({ matched_level: 'sub_agency', matched_name: 'Department of the Army' });
  });

  it('a narrower string that contains the key is not the sub-agency: labelled department with the literal string', () => {
    const out = matchedPrimesForRow({ subAgency: 'Army', parentAgency: 'Department of Defense', name: 'x' }, primes);
    expect(out.find((p) => p.name === 'Corps Prime')).toMatchObject({ matched_level: 'department', matched_name: 'U.S. ARMY CORPS OF ENGINEERS' });
  });
});
