import { describe, expect, it } from 'vitest';
import { MIN_TOKEN_LENGTH, verifyWriterToken } from './writer-token';

const GOOD = 'w'.repeat(MIN_TOKEN_LENGTH + 8);

describe('verifyWriterToken', () => {
  it('accepts only the exact token', () => {
    expect(verifyWriterToken(GOOD, GOOD)).toBe(true);
    expect(verifyWriterToken(GOOD + 'x', GOOD)).toBe(false);
    expect(verifyWriterToken('short', GOOD)).toBe(false); // different length: still a constant-time compare (hashed)
    expect(verifyWriterToken('', GOOD)).toBe(false);
    expect(verifyWriterToken(null, GOOD)).toBe(false);
  });
  it('an unset or too-short ORBITAL_WRITER_TOKEN accepts nothing (the kill switch)', () => {
    expect(verifyWriterToken(GOOD, undefined)).toBe(false);
    expect(verifyWriterToken('x'.repeat(10), 'x'.repeat(10))).toBe(false);
  });
});
