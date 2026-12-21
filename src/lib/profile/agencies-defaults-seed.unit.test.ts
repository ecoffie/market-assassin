import { describe, expect, it } from 'vitest';
import { agenciesForDefaultsSeed, shouldEnforceAgencyFilter } from './agencies-provenance';

describe('agenciesForDefaultsSeed — someone else\'s defaults never become a member\'s confirmed boundary', () => {
  it('never overwrites a list the member confirmed', () => {
    expect(agenciesForDefaultsSeed(['Department of Defense'], {
      agencies: ['Department of Health and Human Services'], agencies_source: 'user_confirmed',
    })).toEqual({});
  });

  it('stamps seeded defaults auto_seeded, so they are not enforced as a hard filter', () => {
    const out = agenciesForDefaultsSeed(['Department of Defense'], { agencies: [], agencies_source: null });
    expect(out).toEqual({ agencies: ['Department of Defense'], agencies_source: 'auto_seeded' });
    expect(shouldEnforceAgencyFilter(out.agencies_source)).toBe(false);
  });

  it('a new row (no current settings) is seeded auto_seeded', () => {
    expect(agenciesForDefaultsSeed(['NASA'], null)).toEqual({ agencies: ['NASA'], agencies_source: 'auto_seeded' });
  });

  it('empty defaults leave agencies untouched', () => {
    expect(agenciesForDefaultsSeed([], { agencies: ['NASA'], agencies_source: 'auto_seeded' })).toEqual({});
  });
});
