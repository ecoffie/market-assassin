/** NAICS 2022 concordance used by the coded market. A 2017 code and its 2022 successor are both counted; siblings are not. */
import { describe, it, expect } from 'vitest';
import { codedMarketOverstatement, naicsCodesForMarket } from './naics-2022-crosswalk';

describe('naicsCodesForMarket', () => {
  it('333318 includes the 2022 successor 333310 and not the sibling codes that also merged into 333310', () => {
    expect(naicsCodesForMarket('333318').sort()).toEqual(['333310', '333318']);
  });

  it('a 2022 code includes the 2017 codes merged into it, so pre-2022 awards stay in the market', () => {
    expect(naicsCodesForMarket('333310').sort()).toEqual(['333310', '333314', '333316', '333318']);
  });

  it('a code with no concordance entry is only itself', () => {
    expect(naicsCodesForMarket('541330')).toEqual(['541330']);
  });

  it('333318 discloses that its 2022 successor also contains 333314 and 333316', () => {
    expect(codedMarketOverstatement('333318')).toBe(
      'Post-2022 NAICS 333310 data also includes the former 333314 and 333316 work, so the figure may overstate the 333318 market.',
    );
    expect(codedMarketOverstatement('541330')).toBeNull();
    expect(codedMarketOverstatement('333310')).toBeNull();
  });
});
