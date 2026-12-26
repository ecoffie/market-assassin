import { describe, expect, it } from 'vitest';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import { agencyConfirmOffer, keepsOtherAgencies, mergeKeepOtherAgencies, sameAgencyList } from './agency-confirmation';

const row = (o: Record<string, unknown> = {}) => ({ agencies: ['GSA', 'NOAA'], agencies_source: null, aggregated_profile: null, ...o });

describe('agencyConfirmOffer', () => {
  it('splits what the filter can enforce from what it ignores, and keeps the stored list exact', () => {
    expect(agencyConfirmOffer(row({ agencies: ['GSA', ' ', 'IT services '] })))
      .toEqual({ agencies: ['GSA', 'IT services '], recognized: ['GSA'], unrecognized: ['IT services '] });
  });
  it.each([[null], [row({ agencies: null })], [row({ agencies: 'GSA' })], [row({ agencies: ['IT services'] })],
    [row({ agencies_source: 'user_confirmed' })], [row({ agencies_source: 'auto_seeded' })],
    [row({ aggregated_profile: mergeKeepOtherAgencies({}, 't') })]])('nothing to ask: %j', (r) => {
    expect(agencyConfirmOffer(r)).toBeNull();
  });

  it('the answer is what changes the email: Navy is delivered before "only these" and not after', () => {
    const notices = [{ d: 'DEPT OF DEFENSE', s: 'DEPT OF THE NAVY' }, { d: 'GENERAL SERVICES ADMINISTRATION', s: '' }];
    const sent = (source: string | null) => filterByProfileAgencies(notices, agencyConfirmOffer(row())!.agencies,
      (n) => ({ department: n.d, subTier: n.s }), { agenciesSource: source }).rows.map((n) => n.d);
    expect(sent(null)).toEqual(['DEPT OF DEFENSE', 'GENERAL SERVICES ADMINISTRATION']);
    expect(sent('user_confirmed')).toEqual(['GENERAL SERVICES ADMINISTRATION']);
  });
});

describe('the remembered answer', () => {
  it('keeps every other profile key, and tolerates a missing or malformed profile', () => {
    expect(mergeKeepOtherAgencies({ alert_mode: 'focused' }, 't')).toEqual({ alert_mode: 'focused', agency_list_decision: { keep_others: true, updated_at: 't' } });
    for (const bad of [null, 'x', []]) expect(keepsOtherAgencies(mergeKeepOtherAgencies(bad, 't'))).toBe(true);
    for (const none of [null, 'x', [], {}, { agency_list_decision: 'yes' }, { agency_list_decision: { keep_others: 'true' } }]) expect(keepsOtherAgencies(none)).toBe(false);
  });
});

it('sameAgencyList: same entries in the same order', () => {
  expect(sameAgencyList(['A', 'B'], ['A', 'B'])).toBe(true);
  for (const other of [['B', 'A'], ['A'], ['A', 'B', 'C'], undefined]) expect(sameAgencyList(other, ['A', 'B'])).toBe(false);
});
