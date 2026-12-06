import { describe, it, expect } from 'vitest';
import { isCitedFinding } from './cited-findings';

/**
 * ONE rule for "may this be stated as a buyer pain point": get_agency_intel (#2249) and understand_customer (#2264)
 * both call it, so the MCP tools and Ask Mindy (which calls them through the registry) can never disagree.
 */
describe('isCitedFinding: only cited GAO / IG findings may be stated as pain points', () => {
  it('a SOURCE_FACT row with a source link and text is a cited finding', () => {
    expect(isCitedFinding({ provenance: 'SOURCE_FACT', source_url: 'https://www.gao.gov/products/gao-25-107', text: 'Backlog of disability claims' })).toBe(true);
  });

  it('an UNCITED pain point is never a cited finding: legacy, interpretation, no link, or empty text', () => {
    expect(isCitedFinding({ provenance: 'LEGACY_MANUAL', source_url: 'https://www.gao.gov/x', text: 'Aging fleet needs $2B modernization (Source: GAO)' })).toBe(false);
    expect(isCitedFinding({ provenance: 'MINDY_INTERPRETATION', source_url: null, text: 'Probably struggling with IT' })).toBe(false);
    expect(isCitedFinding({ provenance: 'SOURCE_FACT', source_url: null, text: 'No link, so no citation' })).toBe(false);
    expect(isCitedFinding({ provenance: 'SOURCE_FACT', source_url: '   ', text: 'Blank link' })).toBe(false);
    expect(isCitedFinding({ provenance: 'SOURCE_FACT', source_url: 'https://www.gao.gov/x', text: '  ' })).toBe(false);
    expect(isCitedFinding({ provenance: undefined, source_url: 'https://www.gao.gov/x', text: 'No provenance' })).toBe(false);
  });
});
