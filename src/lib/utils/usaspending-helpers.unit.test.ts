/**
 * Q10 regression tests (2026-12-06):
 * `generateAlternativeSearchOptions` in `usaspending-helpers.ts` used truthy checks on
 * `inputs.veteranStatus` / `inputs.businessType`, treating the UI's default placeholder
 * `"Not Applicable"` (and `"N/A"` / `"None"`) as an active set-aside filter.
 */
import { describe, expect, it } from 'vitest';
import { generateAlternativeSearchOptions } from './usaspending-helpers';

describe('Q10: generateAlternativeSearchOptions does not treat "Not Applicable" as an active filter', () => {
  it('NAICS + veteranStatus="Not Applicable" (no businessType) does NOT suggest removing a business-type filter', () => {
    const alts = generateAlternativeSearchOptions({
      naicsCode: '484230',
      businessType: '',
      veteranStatus: 'Not Applicable',
    });
    const labels = alts.map((a) => a.label);
    expect(labels).not.toContain('Remove Business Type Filter');
    expect(labels).not.toContain('Keep NAICS Only');
    expect(labels).not.toContain('Keep Business Type Only');
  });

  it('NAICS + zipCode + veteranStatus="Not Applicable" does NOT suggest Keep NAICS Only or Keep Business Type Only', () => {
    const alts = generateAlternativeSearchOptions({
      naicsCode: '484230',
      zipCode: '33101',
      businessType: '',
      veteranStatus: 'Not Applicable',
    });
    const labels = alts.map((a) => a.label);
    expect(labels).not.toContain('Remove Business Type Filter');
    expect(labels).not.toContain('Keep NAICS Only');
    expect(labels).not.toContain('Keep Business Type Only');
    // Location and NAICS-prefix alternatives still appear, with veteranStatus normalized out.
    expect(labels).toContain('Expand to All Locations');
    for (const alt of alts) {
      expect(alt.filters.veteranStatus).not.toBe('Not Applicable');
    }
  });

  it('only placeholder values ("Not Applicable", "N/A", "None") with no NAICS or zip produces NO "Remove All Filters" option', () => {
    for (const placeholder of ['Not Applicable', 'not applicable', 'N/A', 'None', '   ']) {
      const alts = generateAlternativeSearchOptions({
        businessType: '',
        veteranStatus: placeholder,
      });
      expect(alts, `placeholder=${placeholder}`).toEqual([]);
    }
    expect(generateAlternativeSearchOptions({
      businessType: 'Not Applicable',
      veteranStatus: 'Not Applicable',
    })).toEqual([]);
    // Non-string runtime inputs (e.g. unvalidated JSON boolean) never throw.
    expect(generateAlternativeSearchOptions({
      veteranStatus: false as unknown as string,
      businessType: null as unknown as string,
    })).toEqual([]);
  });

  it('a real set-aside filter (Small Business or SDVOSB) STILL generates the business-type alternatives', () => {
    const sbAlts = generateAlternativeSearchOptions({
      naicsCode: '484230',
      zipCode: '33101',
      businessType: 'Small Business',
      veteranStatus: 'Not Applicable',
    });
    const sbLabels = sbAlts.map((a) => a.label);
    expect(sbLabels).toContain('Remove Business Type Filter');
    expect(sbLabels).toContain('Keep NAICS Only');
    expect(sbLabels).toContain('Keep Business Type Only');
    expect(sbLabels).toContain('Remove All Filters');

    const vetAlts = generateAlternativeSearchOptions({
      naicsCode: '484230',
      businessType: '',
      veteranStatus: 'SDVOSB',
    });
    expect(vetAlts.map((a) => a.label)).toContain('Remove Business Type Filter');
  });
});
