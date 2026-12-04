import { describe, it, expect } from 'vitest';
import { termOfArtPscCodes, termOfArtNaicsCodes } from './sector-expansions';
import { buildMarketFilter } from './keyword-coverage';

describe('hospital construction term of art', () => {
  it('pins hospital construction/renovation phrasings', () => {
    for (const k of ['hospital construction renovation', 'VA hospital construction', 'renovation of medical center', 'VAMC renovation', 'clinic build-out']) {
      expect(termOfArtPscCodes(k)).toEqual(['Y1DA', 'Z2DA', 'Y1DZ']); // construction + repair/alteration, no maintenance
      expect(termOfArtNaicsCodes(k)).toEqual(['236220']);
    }
  });
  it('maintenance is pinned only when the ask names it (Z1DA is recurring maintenance)', () => {
    expect(termOfArtPscCodes('hospital maintenance services')).toEqual(['Z1DA']);
    expect(termOfArtPscCodes('VA hospital construction, renovation and maintenance')).toEqual(['Y1DA', 'Z2DA', 'Y1DZ', 'Z1DA']);
    expect(termOfArtPscCodes('hospital renovation')).not.toContain('Z1DA');
  });
  it('never pins non-construction hospital work', () => {
    for (const k of ['hospital staffing', 'medical center IT support', 'clinic janitorial services', 'construction management software']) {
      expect(termOfArtPscCodes(k)).toBeNull();
    }
  });
  it('never pins work bought FOR a hospital that is not on the facility (equipment, IT, software, services)', () => {
    for (const k of ['hospital equipment repair', 'medical center construction management software', 'hospital IT maintenance',
      'biomedical equipment maintenance at a VA hospital', 'clinic software build-out', 'hospital network renovation', 'infirmary supplies repair']) {
      expect(termOfArtPscCodes(k)).toBeNull();
      expect(termOfArtNaicsCodes(k)).toBeNull();
    }
  });
  it('pharmacy and laundry asks without a construction word stay unpinned', () => {
    expect(termOfArtPscCodes('hospital pharmacy services maintenance')).toBeNull();
    expect(termOfArtPscCodes('hospital laundry maintenance')).toBeNull();
  });
  it('never pins equipment or clinical repair at a hospital (Reviewer A cases)', () => {
    for (const k of ['biomedical equipment repair at VA clinics', 'hospital bed repair', 'x-ray machine repair hospital',
      'dental clinic repair services', 'medical equipment maintenance for VA hospitals', 'hospital IT systems maintenance',
      'clinic software maintenance']) {
      expect(termOfArtPscCodes(k), k).toBeNull();
      expect(termOfArtNaicsCodes(k), k).toBeNull();
    }
  });
  it('still pins building work at a hospital, including systems of the building', () => {
    expect(termOfArtPscCodes('pharmacy renovation at VA medical center')).not.toBeNull();
    expect(termOfArtPscCodes('hospital laundry renovation')).not.toBeNull();
    expect(termOfArtPscCodes('hospital HVAC systems maintenance')).toEqual(['Z1DA']);
    expect(termOfArtPscCodes('hospital imaging suite renovation')).not.toBeNull();
  });
  it('the ordinary word "it" does not exclude a facility ask (IT is matched case-sensitively)', () => {
    expect(termOfArtPscCodes('renovate the hospital and maintain it')).toEqual(['Y1DA', 'Z2DA', 'Y1DZ', 'Z1DA']);
  });
  it('a pinned coverage ranks sections by PSC only — the literal phrase is not ANDed back in', () => {
    const f = buildMarketFilter({ coverage: { keyword: 'hospital construction renovation', pinnedPscCodes: ['Y1DA', 'Z2DA', 'Y1DZ'] } as never })!;
    expect(f.psc_codes).toEqual(['Y1DA', 'Z2DA', 'Y1DZ']);
    expect(f.keywords).toBeUndefined();
  });
});
