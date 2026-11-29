import { describe, expect, it } from 'vitest';
import { escapeLikePattern } from './access-end-sources';

describe('escapeLikePattern', () => {
  it('escapes LIKE metacharacters so an email matches only itself', () => {
    expect(escapeLikePattern('first_last%x@ex.com')).toBe('first\\_last\\%x@ex.com');
    expect(escapeLikePattern('a\\b@ex.com')).toBe('a\\\\b@ex.com');
    expect(escapeLikePattern('plain@ex.com')).toBe('plain@ex.com');
  });
});
