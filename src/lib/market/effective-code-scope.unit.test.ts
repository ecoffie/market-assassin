import { describe, expect, it } from 'vitest';
import { buildMarketFilter } from './keyword-coverage';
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
    expect(effectiveCodeScope({
      naics: '238220',
      psc: '',
      marketFilter: { psc_codes: ['1385', '1386'], mode: 'keyword_psc' },
    })).toEqual({ naics: null, psc: null });
  });
});
