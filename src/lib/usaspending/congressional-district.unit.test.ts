import { describe, it, expect } from 'vitest';
import { parseCongressionalDistrict, districtFilterKey } from './congressional-district';
import { locationFiltersFor } from './awards-search';

describe('parseCongressionalDistrict', () => {
  it.each([
    ['MS-02', 'MS-02'], ['MS02', 'MS-02'], ['ms 2', 'MS-02'], ['Mississippi-2', 'MS-02'], ['TX-33', 'TX-33'],
    ['CA52', 'CA-52'], ['New York 13', 'NY-13'],
  ])('%s → %s', (raw, label) => {
    const r = parseCongressionalDistrict(raw);
    expect(r.ok && r.value.label).toBe(label);
  });

  it('reads at-large spellings as "00"', () => {
    for (const raw of ['AK-AL', 'AK-00', 'AK 0', 'Alaska at-large', 'WY-AT-LARGE']) {
      const r = parseCongressionalDistrict(raw);
      expect(r.ok && r.value.district).toBe('00');
      expect(r.ok && r.value.atLarge).toBe(true);
    }
  });

  it('a bare number takes the state hint; without one it is refused, not guessed', () => {
    const r = parseCongressionalDistrict('2', 'Mississippi');
    expect(r.ok && r.value.label).toBe('MS-02');
    expect(parseCongressionalDistrict('2').ok).toBe(false);
  });

  it('the state inside the value wins over the hint', () => {
    const r = parseCongressionalDistrict('TX-33', 'MS');
    expect(r.ok && r.value.state).toBe('TX');
  });

  it('rejects junk and out-of-range numbers', () => {
    expect(parseCongressionalDistrict('ZZ-02').ok).toBe(false);
    expect(parseCongressionalDistrict('MS-99').ok).toBe(false);
    expect(parseCongressionalDistrict('MS-').ok).toBe(false);
    expect(parseCongressionalDistrict('').ok).toBe(false);
  });
});

describe('locationFiltersFor with a district', () => {
  it('sends district_current by default, two-digit, with country + state', () => {
    expect(locationFiltersFor('MS', 'pop', '02')).toEqual([
      { place_of_performance_locations: [{ country: 'USA', state: 'MS', district_current: '02' }] },
    ]);
  });

  it('sends district_original when asked, and never both keys', () => {
    const [f] = locationFiltersFor('MS', 'recipient', '02', 'original') as Record<string, Array<Record<string, string>>>[];
    expect(f.recipient_locations[0]).toEqual({ country: 'USA', state: 'MS', district_original: '02' });
    expect(f.recipient_locations[0].district_current).toBeUndefined();
  });

  it('"both" applies the district to place of performance and recipient', () => {
    const fs = locationFiltersFor('TX', 'both', '33');
    expect(fs).toHaveLength(2);
    expect(JSON.stringify(fs)).toContain('"place_of_performance_locations":[{"country":"USA","state":"TX","district_current":"33"}]');
    expect(JSON.stringify(fs)).toContain('"recipient_locations":[{"country":"USA","state":"TX","district_current":"33"}]');
  });

  it('no state → no location filter at all (USASpending rejects a district without a state)', () => {
    expect(locationFiltersFor(undefined, 'pop', '02')).toEqual([null]);
  });

  it('maps basis to the USASpending key', () => {
    expect(districtFilterKey('current')).toBe('district_current');
    expect(districtFilterKey('original')).toBe('district_original');
  });
});

describe('reported district codes', () => {
  it('normalizes the forms USASpending stores', async () => {
    const { normalizeReportedDistrict } = await import('./congressional-district');
    expect(normalizeReportedDistrict('6')).toBe('06');
    expect(normalizeReportedDistrict('06')).toBe('06');
    expect(normalizeReportedDistrict('6.0')).toBe('06');
    expect(normalizeReportedDistrict('00')).toBe('00');
    expect(normalizeReportedDistrict('')).toBeNull();
    expect(normalizeReportedDistrict('ZZ')).toBeNull();
  });
});
