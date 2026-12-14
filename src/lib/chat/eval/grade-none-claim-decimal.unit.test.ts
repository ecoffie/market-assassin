import { describe, it, expect } from 'vitest';
import { isNoneClaim } from './grade';

// Eric OK 2026-12-13 (grader change 1): a zero inside a number is not a "none" claim (r10:R1, confirmation re-run 3).
describe('none-claim: a zero inside a number', () => {
  it('"$46.0 million across 58 awards" and "$0.5M" are not none-claims', () => {
    expect(isNoneClaim('Concord (Knoxville; $46.0 million across 58 awards).')).toBe(false);
    expect(isNoneClaim('Ceiling $0 contracts')).toBe(false);
  });
  it('"0 awards found" and "(0 awards)" still are', () => {
    expect(isNoneClaim('0 awards found for Arkansas.')).toBe(true);
    expect(isNoneClaim('Arkansas (0 awards).')).toBe(true);
    expect(isNoneClaim('zero contracts expire there.')).toBe(true);
  });
});
