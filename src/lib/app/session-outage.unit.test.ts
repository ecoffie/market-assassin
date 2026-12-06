import { describe, expect, it } from 'vitest';
import { classifySessionFailure, decideBootstrapFailure } from './session-outage';

describe('classifySessionFailure — only 401/403 sign a user out', () => {
  it.each([401, 403])('%i → rejected', (s) => expect(classifySessionFailure(s)).toBe('rejected'));
  it.each([null, undefined, 0, 200, 400, 404, 408, 429, 500, 502, 503, 504])('%s → unavailable', (s) =>
    expect(classifySessionFailure(s as number | null | undefined)).toBe('unavailable'));
});

describe('decideBootstrapFailure', () => {
  it('no session or a refused session clears (unchanged behaviour)', () => {
    for (const outcome of ['no-session', 'rejected'] as const) {
      expect(decideBootstrapFailure({ outcome, liveEmail: 'a@x.test', storedTokenEmail: 'a@x.test' })).toBe('clear');
    }
  });

  it('outage + a cached MI token for the SAME account → keep working on it', () => {
    expect(decideBootstrapFailure({ outcome: 'unavailable', liveEmail: 'A@x.test ', storedTokenEmail: 'a@x.test' })).toBe('use-cached');
  });

  it('outage + a cached token for ANOTHER account → never used; keep storage and retry', () => {
    expect(decideBootstrapFailure({ outcome: 'unavailable', liveEmail: 'a@x.test', storedTokenEmail: 'b@x.test' })).toBe('keep-and-retry');
  });

  it('outage with no cached token or unknown identity → keep and retry, never clear', () => {
    expect(decideBootstrapFailure({ outcome: 'unavailable', liveEmail: 'a@x.test', storedTokenEmail: null })).toBe('keep-and-retry');
    expect(decideBootstrapFailure({ outcome: 'unavailable', liveEmail: null, storedTokenEmail: 'a@x.test' })).toBe('keep-and-retry');
  });
});
