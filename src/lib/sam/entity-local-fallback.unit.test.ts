import { describe, expect, it } from 'vitest';
import { rankedNameFilters, samDataDate } from './entity-local-fallback';

describe('samDataDate: the date of the data, not of the import', () => {
  it('bulk rows use the monthly file date', () =>
    expect(samDataDate({ source: 'sam_public_extract', sam_source_snapshot: '2020-03-01', synced_at: '2020-03-27T10:00:00Z' })).toBe('2020-03-01'));
  it('a bulk row with no recorded file is unknown, never the import date', () =>
    expect(samDataDate({ source: 'sam_public_extract', sam_source_snapshot: null, synced_at: '2020-03-27T10:00:00Z' })).toBeNull());
  it('a live refresh uses its own date, not the older file date left on the row', () =>
    expect(samDataDate({ source: 'sam_entity_api', sam_source_snapshot: '2020-03-01', synced_at: '2020-04-23T01:07:06Z' })).toBe('2020-04-23'));
  it('an unknown writer or an unreadable date is unknown', () => {
    expect(samDataDate({ source: 'other', synced_at: '2020-04-23T01:07:06Z' })).toBeNull();
    expect(samDataDate({ source: 'sam_entity_api', synced_at: 'soon' })).toBeNull();
    expect(samDataDate({})).toBeNull();
  });
});

const js = (re: string) => new RegExp(re, 'i');

describe('rankedNameFilters', () => {
  const contains = (q: string, n: string) => js(rankedNameFilters(q)!.contains).test(n);
  const exact = (q: string, n: string) => js(rankedNameFilters(q)!.exact).test(n);
  it('exact ignores case, punctuation and the legal ending, and nothing else', () => {
    for (const n of ['LEIDOS, INC.', 'Leidos', 'LEIDOS L.L.C.', 'LEIDOS CO., LTD']) expect(exact('leidos inc', n), n).toBe(true);
    for (const n of ['LEIDOS HOLDINGS, INC.', 'ONEIDA-LEIDOS JV, LLC', 'KALEIDOSCOPE GROUP LLC']) expect(exact('leidos inc', n), n).toBe(false);
  });
  it('contains matches whole words only', () => {
    expect(contains('Leidos', 'ONEIDA-LEIDOS JV, LLC')).toBe(true);
    expect(contains('Leidos', 'KALEIDOSCOPE GROUP LLC')).toBe(false);
  });
  it('a legal word in the middle of a name is kept', () =>
    expect(contains('Walsh Construction Company II, LLC', 'WALSH CONSTRUCTION COMPANY II, LLC')).toBe(true));
  it('"&" and "and" are the same, accents are folded, symbols split words', () => {
    expect(contains('Johnson & Johnson', 'JOHNSON AND JOHNSON')).toBe(true);
    expect(contains('Johnson and Johnson', 'JOHNSON & JOHNSON INC')).toBe(true);
    expect(contains('Peña Group', 'PENA GROUP LLC')).toBe(true);
    expect(contains('AT&T', 'AT&T CORP')).toBe(true);
  });
  it('"... and Company" is exact, with or without the ending', () => {
    for (const q of ['Eli Lilly and Company', 'Eli Lilly & Co', 'Eli Lilly']) expect(exact(q, 'ELI LILLY AND COMPANY'), q).toBe(true);
    expect(exact('Eli Lilly and Company', 'ELI LILLY FOUNDATION')).toBe(false);
  });
  it('a one-letter name keeps its legal ending and stays searchable', () => {
    expect(exact('X Corp', 'X CORP.')).toBe(true);
    expect(exact('J & Co', 'J & CO')).toBe(true);
  });
  it('"The" is optional at either end', () => {
    for (const n of ['BOEING COMPANY, THE', 'THE BOEING COMPANY', 'BOEING CO']) expect(exact('Boeing Company, The', n), n).toBe(true);
    for (const n of ['BOEING COMPANY, THE', 'THE BOEING COMPANY', 'BOEING CO']) expect(exact('The Boeing Company', n), n).toBe(true);
    expect(exact('Boeing', 'BOEING COMPANY, THE')).toBe(true);
  });
  it('a name made only of legal words is still searchable; empty and one-letter names are not', () => {
    expect(rankedNameFilters('The Company')!.ilike).toBe('%The%');
    expect(rankedNameFilters('Company')!.ilike).toBe('%Company%');
    for (const n of ['', ' %_ ', 'a']) expect(rankedNameFilters(n)).toBeNull();
  });
  it('typed text cannot add its own pattern', () => expect(rankedNameFilters('a.*(b)|c')!.ilike).toBe('%a%b%c%'));
});
