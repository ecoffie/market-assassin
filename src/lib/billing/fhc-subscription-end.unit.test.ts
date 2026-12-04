import { describe, expect, it } from 'vitest';
import { purchaseGrantsAssassinStandard, purchaseGrantsHunterPro } from './fhc-subscription-end';

describe('what a purchase grants (structured keys, not loose words)', () => {
  it('matches the tier / bundle / product id updateAccessFlags grants on', () => {
    expect(purchaseGrantsHunterPro({ product_id: null, product_name: null, tier: 'hunter_pro' })).toBe(true);
    expect(purchaseGrantsHunterPro({ product_id: 'x', product_name: null, bundle: 'govcon-starter-bundle' })).toBe(true);
    expect(purchaseGrantsHunterPro({ product_id: 'opportunity-hunter-pro', product_name: null })).toBe(true);
    expect(purchaseGrantsAssassinStandard({ product_id: null, product_name: null, bundle: 'pro-giant-bundle' })).toBe(true);
    expect(purchaseGrantsAssassinStandard({ product_id: 'market-assassin-standard', product_name: null })).toBe(true);
  });
  it('a structured row for another product never matches on its name', () => {
    expect(purchaseGrantsHunterPro({ product_id: 'fhc-membership', product_name: 'Complete GovCon Guide', tier: 'fhc_membership' })).toBe(false);
    expect(purchaseGrantsHunterPro({ product_id: 'bootcamp', product_name: 'Bounty Hunter Bootcamp', tier: 'unknown' })).toBe(false);
    expect(purchaseGrantsAssassinStandard({ product_id: 'starter', product_name: 'GovCon Starter Bundle', tier: 'unknown', bundle: 'starter' })).toBe(false);
  });
  it('legacy rows with no structured key fall back to full product phrases only', () => {
    expect(purchaseGrantsHunterPro({ product_id: null, product_name: 'Opportunity Hunter Pro', tier: 'unknown' })).toBe(true);
    expect(purchaseGrantsHunterPro({ product_id: null, product_name: 'The Complete Hunter Course', tier: null })).toBe(false);
    expect(purchaseGrantsAssassinStandard({ product_id: null, product_name: 'Market Assassin Standard' })).toBe(true);
  });
});
