import { describe, expect, it } from 'vitest';
import { contaminated, parseAnswer, score, tally } from './dod-awards-panel';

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

describe('score', () => {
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
