import { describe, expect, it } from 'vitest';
import { customerTypedCodes, dropUntypedCodes } from './args';

const N = { naics: [] as string[], psc: [] as string[] };
const naics = (...c: string[]) => ({ naics: c, psc: [] as string[] });

describe('dropUntypedCodes: research calls carry only codes the customer typed or the evidence holds', () => {
  it('drops a code nobody typed and nothing returned (the P9 study B3 pattern)', () => {
    const r = dropUntypedCodes({ keyword: 'janitorial', naics: '5617,5612', state: 'GA' }, N, 'Who cleans federal offices in Georgia?');
    expect(r.input).toEqual({ keyword: 'janitorial', state: 'GA' });
    expect(r.dropped).toEqual(['naics:5617', 'naics:5612']);
  });

  it('keeps a code the customer typed, by prefix either way', () => {
    const r = dropUntypedCodes({ naics: ['561720', '561210'] }, naics('5617'), 'janitorial 5617');
    expect(r.input).toEqual({ naics: ['561720'] });
    expect(r.dropped).toEqual(['naics:561210']);
  });

  it('keeps a code an earlier tool result or the profile holds', () => {
    const evidence = 'Profile: Acme LLC, registered NAICS 238220.\n{"naics_code":"561720","via":"naics_vocabulary"}';
    const r = dropUntypedCodes({ naics_codes: '238220,561720' }, N, evidence);
    expect(r.dropped).toEqual([]);
    expect(r.input).toEqual({ naics_codes: '238220,561720' });
  });

  it('matches whole tokens only: a dollar figure or a longer code is not evidence', () => {
    const r = dropUntypedCodes({ naics: '5617' }, N, 'Obligated $5617 and NAICS 561720 elsewhere');
    expect(r.dropped).toEqual(['naics:5617']);
  });

  it('cleans nested advanced/filters and removes an emptied block', () => {
    const r = dropUntypedCodes({ query: 'hvac', advanced: { naics: '238220' }, filters: { psc: 'J041', set_aside: 'SDVOSB' } }, N, 'hvac work');
    expect(r.input).toEqual({ query: 'hvac', filters: { set_aside: 'SDVOSB' } });
    expect(r.dropped).toEqual(['naics:238220', 'psc:J041']);
  });

  it('leaves a call with no code keys untouched (same object)', () => {
    const input = { company: 'Acme', limit: 10 };
    const r = dropUntypedCodes(input, N, '');
    expect(r.input).toBe(input);
    expect(r.dropped).toEqual([]);
  });

  it('handles a numeric code', () => {
    expect(dropUntypedCodes({ naics: 561720 }, N, 'NAICS 561720').input).toEqual({ naics: 561720 });
    expect(dropUntypedCodes({ naics: 561720 }, N, 'cleaning').input).toEqual({});
  });

  it('splits a space-separated list: one typed code does not carry the rest (Codex P2)', () => {
    const r = dropUntypedCodes({ naics: '541512 561720' }, naics('541512'), 'IT services 541512');
    expect(r.input).toEqual({ naics: '541512' });
    expect(r.dropped).toEqual(['naics:561720']);
  });

  it('a comma is a list delimiter in evidence, not only in money (Codex P2)', () => {
    expect(dropUntypedCodes({ psc: 'R408,R499' }, N, 'PSC R408,R499 please').dropped).toEqual([]);
    expect(dropUntypedCodes({ naics: '234' }, N, 'obligated 1,234,567').dropped).toEqual(['naics:234']);
    expect(dropUntypedCodes({ naics: '5617' }, N, 'obligated $1,5617').dropped).toEqual(['naics:5617']);
  });
});

describe('customerTypedCodes: codes typed after NAICS or PSC, prefixes included (Codex P2)', () => {
  it('reads prefixes and lists', () => {
    expect(customerTypedCodes('Who has NAICS 5617 work?')).toEqual(naics('5617'));
    expect(customerTypedCodes('naics codes 541512, 541519 and 5415')).toEqual(naics('541512', '541519', '5415'));
    expect(customerTypedCodes('PSC R408 or J041 in Texas')).toEqual({ naics: [], psc: ['R408', 'J041'] });
    expect(customerTypedCodes('janitorial work in Georgia')).toEqual(N);
  });
});

describe('NAICS and PSC provenance stay separate (Codex P2)', () => {
  it('a NAICS prefix does not authorize a PSC code with the same digits', () => {
    const r = dropUntypedCodes({ naics: '561110', psc: '5610' }, customerTypedCodes('admin support under NAICS 56'), 'admin support under NAICS 56');
    expect(r.input).toEqual({ naics: '561110' });
    expect(r.dropped).toEqual(['psc:5610']);
  });
});

describe('PSC prefixes (Codex P2)', () => {
  it('reads a two-character PSC category and keeps a code under it', () => {
    const typed = customerTypedCodes('Who buys work under PSC R6 in Georgia?');
    expect(typed).toEqual({ naics: [], psc: ['R6'] });
    expect(dropUntypedCodes({ state: 'GA', psc: 'R699' }, typed, 'Who buys work under PSC R6 in Georgia?').dropped).toEqual([]);
  });
  it('reads letter-only PSC prefixes typed in capitals and stops at the next word', () => {
    const typed = customerTypedCodes('Who buys work under PSC DA in Georgia?');
    expect(typed).toEqual({ naics: [], psc: ['DA'] });
    expect(dropUntypedCodes({ state: 'GA', psc: 'DA01' }, typed, 'Who buys work under PSC DA in Georgia?').dropped).toEqual([]);
    expect(customerTypedCodes('PSC R and DA10')).toEqual({ naics: [], psc: ['R', 'DA10'] });
    expect(customerTypedCodes('psc da01 please')).toEqual({ naics: [], psc: ['DA01'] });
    expect(customerTypedCodes('what psc is janitorial')).toEqual({ naics: [], psc: [] });
  });
  it('keeps both lists when NAICS and PSC are named in one ask', () => {
    const ask = 'Find buyers for NAICS 56 and PSC R6 in Georgia';
    expect(customerTypedCodes(ask)).toEqual({ naics: ['56'], psc: ['R6'] });
    expect(dropUntypedCodes({ naics: '561110', psc: 'R699' }, customerTypedCodes(ask), ask).dropped).toEqual([]);
    expect(customerTypedCodes('PSC DA, NAICS 5415')).toEqual({ naics: ['5415'], psc: ['DA'] });
  });
  it('reads a code before sentence-ending punctuation and ends the list there', () => {
    expect(customerTypedCodes('Who buys in Georgia under PSC R6?')).toEqual({ naics: [], psc: ['R6'] });
    expect(customerTypedCodes('Find work under NAICS 5617. Also GA')).toEqual({ naics: ['5617'], psc: [] });
    expect(customerTypedCodes('NAICS (561720) please')).toEqual({ naics: ['561720'], psc: [] });
    expect(customerTypedCodes('NAICS 5617.5 rows')).toEqual({ naics: [], psc: [] });
  });
  it('matches a lower-case PSC argument against a typed prefix', () => {
    const ask = 'Who buys under PSC R6 in Georgia?';
    expect(dropUntypedCodes({ state: 'GA', psc: 'r699' }, customerTypedCodes(ask), ask).dropped).toEqual([]);
    expect(dropUntypedCodes({ psc: 'j041' }, N, 'evidence lists J041').dropped).toEqual([]);
  });
  it('a one-digit NAICS token is not a code', () => {
    expect(customerTypedCodes('NAICS 5 things')).toEqual({ naics: [], psc: [] });
  });
});
