/**
 * generateAlternativeSearchOptions must not treat the form default
 * veteranStatus "Not Applicable" (a truthy string) as a set-aside filter.
 *
 * Before this test, a plain NAICS search from the market-research panel (whose
 * veteranStatus default is "Not Applicable") was offered "Remove Business Type
 * Filter" / "Keep NAICS Only" / "Keep Business Type Only", relaxing a filter
 * that was never applied. Same class as src/lib/market/tmr-set-aside.ts.
 */
import { describe, expect, it } from 'vitest';
import { generateAlternativeSearchOptions } from './usaspending-helpers';

const labels = (inputs: Parameters<typeof generateAlternativeSearchOptions>[0]) =>
  generateAlternativeSearchOptions(inputs).map((a) => a.label);

describe('generateAlternativeSearchOptions: "Not Applicable" is not a filter', () => {
  it('veteranStatus "Not Applicable" with no business type offers no business-type relaxations', () => {
    const l = labels({ naicsCode: '484230', zipCode: '20001', businessType: '', veteranStatus: 'Not Applicable' });
    expect(l).not.toContain('Remove Business Type Filter');
    expect(l).not.toContain('Keep NAICS Only');
    expect(l).not.toContain('Keep Business Type Only');
    expect(l).toContain('Expand to All Locations');
  });

  it('a NAICS-only search still offers Remove All Filters, but no business-type relaxation', () => {
    const l = labels({ naicsCode: '484230', veteranStatus: 'Not Applicable' });
    expect(l).not.toContain('Remove Business Type Filter');
    expect(l).toContain('Remove All Filters'); // NAICS is a real filter
  });

  it('only "Not Applicable" set: nothing to relax at all', () => {
    expect(labels({ veteranStatus: 'Not Applicable' })).toEqual([]);
  });

  it('a real set-aside (Small Business, or SDVOSB) still gets the business-type relaxations', () => {
    const sb = labels({ naicsCode: '484230', zipCode: '20001', businessType: 'Small Business', veteranStatus: 'Not Applicable' });
    expect(sb).toEqual(expect.arrayContaining(['Remove Business Type Filter', 'Keep NAICS Only', 'Keep Business Type Only']));
    const vet = labels({ naicsCode: '484230', zipCode: '20001', veteranStatus: 'Service Disabled Veteran' });
    expect(vet).toEqual(expect.arrayContaining(['Remove Business Type Filter', 'Keep NAICS Only', 'Keep Business Type Only']));
  });
});
