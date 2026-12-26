import { describe, expect, it } from 'vitest';
import { mergeSearchDerivedProfile } from './aggregated-profile-merge';

describe('mergeSearchDerivedProfile', () => {
  it('replaces search-derived keys and keeps every other stored key', () => {
    const merged = mergeSearchDerivedProfile(
      { keywords: ['old'], agency_list_decision: { keep_others: true }, alert_mode: 'focused' },
      { keywords: ['new'], agencies: ['NASA'] },
    );
    expect(merged).toEqual({ keywords: ['new'], agencies: ['NASA'], agency_list_decision: { keep_others: true }, alert_mode: 'focused' });
  });

  it.each([[null], [undefined], [[]], ['x']])('treats %j as an empty profile', (existing) => {
    expect(mergeSearchDerivedProfile(existing, { keywords: ['a'] })).toEqual({ keywords: ['a'] });
  });
});
