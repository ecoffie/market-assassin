import { describe, expect, it } from 'vitest';
import { codesConflict, countryInDescription } from './rules';

describe('codesConflict', () => {
  it('flags work codes that cannot go together', () => {
    expect(codesConflict('Q201', '325412')).toBe(true); // managed-care service code on a medication purchase
    expect(codesConflict('8940', '722320')).toBe(true); // a food product coded with caterers
    expect(codesConflict('D307', '236220')).toBe(true); // IT services coded as building construction
  });
  it('does not flag pairings found legitimate in hand review', () => {
    expect(codesConflict('V225', '621910')).toBe(false); // ambulance
    expect(codesConflict('Q503', '339116')).toBe(false); // dental lab
    expect(codesConflict('7210', '314120')).toBe(false); // bed linen is furniture/household, not IT
  });
});

describe('countryInDescription', () => {
  it('ignores New Mexico and turkey the food', () => {
    expect(countryInDescription('DEMO BUILDING 584, HOLLOMAN AFB, NEW MEXICO')).toBe(null);
    expect(countryInDescription('TURKEY HAM SMKD SLC FRZ')).toBe(null);
    expect(countryInDescription('TRAINING COURSE FOR BULGARIA AIR FORCE')).toBe('BULGARIA');
  });
});
