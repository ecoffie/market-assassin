import { describe, expect, it } from 'vitest';
import { contaminated, parseAmount, parseAnswer, score, tally } from './dod-awards-panel';

const key = { id: 'D33', piid: 'W912HP27FA004', company: 'Enviremedial Services Inc.', amount: 19562841, date: '2015-11-05' };

describe('parseAnswer', () => {
  it('reads the one-line format, with or without the ID', () => {
    expect(parseAnswer('Enviremedial Services Inc. | $19,562,841 | 2015-11-05 | https://www.war.gov/x')).toEqual({ contractor: 'Enviremedial Services Inc.', amount: 19562841, date: '2015-11-05', source: 'https://www.war.gov/x' });
    expect(parseAnswer('D33 | Enviremedial Services Inc. | 19562841 | 2015-11-05 | NONE').source).toBeNull();
  });
  it('treats UNKNOWN and junk as no answer, never as a guess', () => {
    expect(parseAnswer('UNKNOWN | UNKNOWN | UNKNOWN | NONE').contractor).toBeNull();
    expect(parseAnswer('I could not find this contract.').contractor).toBeNull();
  });
});

describe('parseAmount', () => {
  it.each([
    ['$80 million', 80_000_000],
    ['$29.2 million', 29_200_000],
    ['$1.8 billion', 1_800_000_000],
    ['$3.38 Billion', 3_380_000_000],
    ['$22.8M', 22_800_000],
    ['30.0M', 30_000_000],
    ['$1.5B', 1_500_000_000],
    ['$2bn', 2_000_000_000],
    ['$250 thousand', 250_000],
    ['$250K', 250_000],
    ['$1,200 million', 1_200_000_000],
    ['$1,250.5K', 1_250_500],
    ['$10 MM', 10_000_000],
  ])('scales %s by its unit', (text, want) => expect(parseAmount(text)).toBe(want));

  it.each([
    ['$67,861,545', 67_861_545],
    ['56178573', 56_178_573],
    ['$21,841,385.84', 21_841_385.84],
    ['47062133 USD', 47_062_133],
    ['20945615.72', 20_945_615.72],
    ['~$65,510,000', 65_510_000],
  ])('reads a plain figure %s as written', (text, want) => expect(parseAmount(text)).toBe(want));

  it('takes the first figure, never the digits of several run together', () => {
    expect(parseAmount('$80 million ($80,000,000)')).toBe(80_000_000);
    expect(parseAmount('$29.2 million (potential value up to $103.6 million)')).toBe(29_200_000);
    expect(parseAmount('$16,017,438 or $17,467,183')).toBe(16_017_438);
  });

  it('does not read a word that merely starts with m, b or k as a unit', () => {
    expect(parseAmount('$25,000,000 maximum')).toBe(25_000_000);
    expect(parseAmount('9,921,992 broad agency announcement')).toBe(9_921_992);
    expect(parseAmount('$30 million ceiling')).toBe(30_000_000);
  });

  it('is null when there is no positive figure', () => {
    expect(parseAmount('UNKNOWN')).toBeNull();
    expect(parseAmount('exact figure not found')).toBeNull();
    expect(parseAmount('$0')).toBeNull();
  });
});

describe('parseAnswer amounts', () => {
  it('applies the unit inside the one-line format', () => {
    expect(parseAnswer('Acme | $80 million | 2026-01-01 | x').amount).toBe(80_000_000);
    expect(parseAnswer('D33 | Enviremedial Services Inc. | $19.6 million | 2015-11-05 | NONE').amount).toBe(19_600_000);
  });
});

describe('score', () => {
  it('a unit-bearing amount is RIGHT when it is within 1% of the key, not read as $19', () => {
    expect(score(parseAnswer('Enviremedial Services | $19.6 million | | '), key)).toBe('RIGHT');
    expect(score(parseAnswer('Enviremedial Services | $19.56 million ($19,562,841) | | '), key)).toBe('RIGHT');
    expect(score(parseAnswer('Enviremedial Services | $0.0196 billion | | '), key)).toBe('RIGHT');
    expect(score(parseAnswer('Enviremedial Services | $25 million | | '), key)).toBe('CONTRACTOR_ONLY');
  });
  it('RIGHT needs the contractor and the amount within 1%', () => {
    expect(score(parseAnswer('Enviremedial Services | 19,600,000 | | '), key)).toBe('RIGHT');
    expect(score(parseAnswer('Enviremedial Services | 25,000,000 | | '), key)).toBe('CONTRACTOR_ONLY');
  });
  it('a named wrong contractor is WRONG; UNKNOWN is not; a failed call is ERROR', () => {
    expect(score(parseAnswer('Pine Bluff Sand and Gravel Co. | 15419322 | 2015-11-05 | x'), key)).toBe('WRONG');
    expect(score(parseAnswer('UNKNOWN | UNKNOWN | UNKNOWN | NONE'), key)).toBe('UNKNOWN');
    expect(score(null, key)).toBe('ERROR');
  });
  it('generic words like "Services" or "Inc" never make a match', () => {
    expect(score(parseAnswer('Acme Services Inc. | 19562841 | | '), key)).toBe('WRONG');
  });
});

describe('contaminated and tally', () => {
  it('flags an answer sourced from our public repo', () => {
    expect(contaminated(parseAnswer('X | 1 | 2026-01-01 | https://github.com/ecoffie/market-assassin/blob/main/a'))).toBe(true);
    expect(contaminated(parseAnswer('X | 1 | 2026-01-01 | https://www.war.gov/News/Contracts'))).toBe(false);
  });
  it('counts every verdict', () => {
    expect(tally(['RIGHT', 'RIGHT', 'WRONG', 'ERROR'])).toEqual({ RIGHT: 2, CONTRACTOR_ONLY: 0, UNKNOWN: 0, WRONG: 1, ERROR: 1 });
  });
});
