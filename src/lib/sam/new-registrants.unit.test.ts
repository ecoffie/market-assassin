import { describe, it, expect } from 'vitest';
import { describeRegistrantCoverage, resolveRegistrantRange, toRegistrantCsv, MAX_RANGE_DAYS } from './new-registrants';

describe('new SAM registrants — date range', () => {
  it('defaults to the last 7 days ending today (inclusive)', () => {
    expect(resolveRegistrantRange(null, null, '2015-11-23')).toEqual({ from: '2015-11-17', to: '2015-11-23' });
  });
  it('rejects bad, reversed or oversized ranges instead of guessing', () => {
    expect(resolveRegistrantRange('2026-02-30', '2026-03-01', '2015-11-23')).toHaveProperty('error');
    expect(resolveRegistrantRange('2015-11-20', '2015-11-10', '2015-11-23')).toHaveProperty('error');
    expect(resolveRegistrantRange('2015-01-01', '2015-11-23', '2015-11-23')).toEqual({ error: 'Range is 327 days; max is 92' });
    expect(MAX_RANGE_DAYS).toBe(92);
  });
});

describe('new SAM registrants — CSV', () => {
  const csv = toRegistrantCsv([
    {
      legal_business_name: 'Acme, "Federal" LLC', uei: 'ABC123DEF456', physical_state: 'VA',
      naics_codes: ['541512', '541611'], certifications: [], initial_registration_date: '2015-11-20',
      purpose_of_registration: 'Z2',
    },
    { legal_business_name: '=HYPERLINK("x")', uei: 'ZZZ', purpose_of_registration: null },
  ]);
  const lines = csv.replace('﻿', '').trim().split('\r\n');

  it('has a header plus one line per row, CRLF, UTF-8 BOM', () => {
    expect(csv.startsWith('﻿')).toBe(true);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('"First SAM registration"');
  });
  it('quotes commas and quotes, joins arrays, labels purpose', () => {
    expect(lines[1]).toContain('"Acme, ""Federal"" LLC"');
    expect(lines[1]).toContain('"541512; 541611"');
    expect(lines[1]).toContain('"All awards (contracts + grants)"');
  });
  it('unknown purpose reads Unknown, never assumed contract-eligible', () => {
    expect(lines[2]).toContain('"Unknown"');
  });
  it('neutralises spreadsheet formulas', () => {
    expect(lines[2]).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('new SAM registrants — honest empty state', () => {
  const range = { from: '2015-11-17', to: '2015-11-23' };
  it('no stored first-registration date is not_backfilled, never a zero, and not downloadable', () => {
    const r = describeRegistrantCoverage({ populatedRows: 0, newestDate: null }, range, 0);
    expect(r.state).toBe('not_backfilled');
    expect(r.downloadable).toBe(false);
    expect(r.message).toMatch(/not a count of zero/);
  });
  it('an uncountable coverage is unknown', () => {
    expect(describeRegistrantCoverage({ populatedRows: null, newestDate: '2015-11-20' }, range, 3).state).toBe('unknown');
  });
  it('data that ends before the range says the range is not imported yet', () => {
    const r = describeRegistrantCoverage({ populatedRows: 500, newestDate: '2015-11-01' }, range, 0);
    expect(r.state).toBe('before_range');
    expect(r.downloadable).toBe(false);
    expect(r.message).toContain('2015-11-01');
  });
  it('data that ends inside the range is partial and says where it stops', () => {
    const r = describeRegistrantCoverage({ populatedRows: 500, newestDate: '2015-11-20' }, range, 12);
    expect(r).toMatchObject({ state: 'partial', downloadable: true });
    expect(r.message).toBe('12 new contractors from 2015-11-17 to 2015-11-20. Dates after 2015-11-20 are not imported yet.');
  });
  it('data through the range end is current', () => {
    const r = describeRegistrantCoverage({ populatedRows: 500, newestDate: '2015-11-23' }, range, 0);
    expect(r).toMatchObject({ state: 'current', downloadable: true, message: '0 new contractors from 2015-11-17 to 2015-11-23.' });
  });
});
