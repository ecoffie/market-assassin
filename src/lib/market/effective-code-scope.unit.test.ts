import { describe, expect, it } from 'vitest';
import { buildMarketFilter, type KeywordCoverage } from './keyword-coverage';
import { termOfArtPscCodes } from './sector-expansions';
import { effectiveCodeScope } from './effective-code-scope';

describe('effectiveCodeScope — provenance = the codes that filtered the rows', () => {
  it('plain NAICS search: the NAICS set, no PSC', () => {
    const marketFilter = buildMarketFilter({ coverage: null, pscCode: '' });
    expect(marketFilter).toBeNull();
    expect(effectiveCodeScope({ naics: '541512, 541611', psc: '', marketFilter }))
      .toEqual({ naics: '541512, 541611', psc: null });
  });

  it('PSC search: find-agencies gets NAICS "" so only the PSC was a filter', () => {
    const marketFilter = buildMarketFilter({ coverage: null, pscCode: 'd316' });
    expect(effectiveCodeScope({ naics: '541512', psc: 'd316', marketFilter }))
      .toEqual({ naics: null, psc: 'D316' });
  });

  it('keyword search: neither the form NAICS nor coverage-derived codes are provenance', () => {
    expect(effectiveCodeScope({
      naics: '561720, 561790', // coverage codes the route wrote into naics
      psc: 'S201',
      marketFilter: { keywords: ['janitorial'], mode: 'keyword' },
    })).toEqual({ naics: null, psc: null });
  });

  it('term-of-art pin (EOD): the pinned PSCs ARE the filter, so they are the provenance', () => {
    const keyword = 'explosive ordnance disposal';
    const pinned = termOfArtPscCodes(keyword);
    expect(pinned).toEqual(expect.arrayContaining(['1385', '1386']));
    const coverage = { keyword, pinnedPscCodes: pinned, coverageCodes: ['336992', '332993'] } as unknown as KeywordCoverage;
    const marketFilter = buildMarketFilter({ coverage, pscCode: 'R425', keyword });
    expect(marketFilter?.mode).toBe('keyword_psc');
    // Coverage NAICS written into naics and the form PSC are both omitted.
    expect(effectiveCodeScope({ naics: '336992, 332993', psc: 'R425', marketFilter }))
      .toEqual({ naics: null, psc: pinned!.join(', ') });
  });
});
