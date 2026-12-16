import { describe, expect, it } from 'vitest';
import { dropUntypedCodes } from './args';

describe('dropUntypedCodes: research calls carry only codes the customer typed or the evidence holds', () => {
  it('drops a code nobody typed and nothing returned (the P9 study B3 pattern)', () => {
    const r = dropUntypedCodes({ keyword: 'janitorial', naics: '5617,5612', state: 'GA' }, [], 'Who cleans federal offices in Georgia?');
    expect(r.input).toEqual({ keyword: 'janitorial', state: 'GA' });
    expect(r.dropped).toEqual(['naics:5617', 'naics:5612']);
  });

  it('keeps a code the customer typed, by prefix either way', () => {
    const r = dropUntypedCodes({ naics: ['561720', '561210'] }, ['5617'], 'janitorial 5617');
    expect(r.input).toEqual({ naics: ['561720'] });
    expect(r.dropped).toEqual(['naics:561210']);
  });

  it('keeps a code an earlier tool result or the profile holds', () => {
    const evidence = 'Profile: Acme LLC, registered NAICS 238220.\n{"naics_code":"561720","via":"naics_vocabulary"}';
    const r = dropUntypedCodes({ naics_codes: '238220,561720' }, [], evidence);
    expect(r.dropped).toEqual([]);
    expect(r.input).toEqual({ naics_codes: '238220,561720' });
  });

  it('matches whole tokens only: a dollar figure or a longer code is not evidence', () => {
    const r = dropUntypedCodes({ naics: '5617' }, [], 'Obligated $5617 and NAICS 561720 elsewhere');
    expect(r.dropped).toEqual(['naics:5617']);
  });

  it('cleans nested advanced/filters and removes an emptied block', () => {
    const r = dropUntypedCodes({ query: 'hvac', advanced: { naics: '238220' }, filters: { psc: 'J041', set_aside: 'SDVOSB' } }, [], 'hvac work');
    expect(r.input).toEqual({ query: 'hvac', filters: { set_aside: 'SDVOSB' } });
    expect(r.dropped).toEqual(['naics:238220', 'psc:J041']);
  });

  it('leaves a call with no code keys untouched (same object)', () => {
    const input = { company: 'Acme', limit: 10 };
    const r = dropUntypedCodes(input, [], '');
    expect(r.input).toBe(input);
    expect(r.dropped).toEqual([]);
  });

  it('handles a numeric code', () => {
    expect(dropUntypedCodes({ naics: 561720 }, [], 'NAICS 561720').input).toEqual({ naics: 561720 });
    expect(dropUntypedCodes({ naics: 561720 }, [], 'cleaning').input).toEqual({});
  });
});
