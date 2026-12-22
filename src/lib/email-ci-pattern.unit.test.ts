import { describe, it, expect } from 'vitest';
import { ciEmailPattern } from '@/lib/email-ci-pattern';

describe('ciEmailPattern', () => {
  it('leaves a plain address unchanged', () => {
    expect(ciEmailPattern('owner@example.com')).toBe('owner@example.com');
  });
  it('escapes LIKE wildcards and the escape character, so they match only themselves', () => {
    expect(ciEmailPattern('a_b%c\\d@example.com')).toBe('a\\_b\\%c\\\\d@example.com');
  });
  it("returns null for PostgREST's unescapable `*`, so the caller uses an exact eq", () => {
    expect(ciEmailPattern('a*b@example.com')).toBeNull();
  });
});
