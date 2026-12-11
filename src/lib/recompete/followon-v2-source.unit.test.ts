/**
 * Step 1 of "show recompete outcomes" (Eric 2026-12-11, option A): the fixed any-winner finder (#3216) stamps its links
 * with their own source, so they can be measured and, after Eric's approval, verified apart from the ~84%-wrong legacy
 * cohort (`usaspending_followon`). Until then the #3153 guard withholds them exactly like the legacy links.
 */
import { describe, expect, it } from 'vitest';
import { followOnRow } from './find-followon-any';
import type { FollowOnMatch, FollowOnParentRecord } from './followon-match';
import {
  CAPTURED_FOLLOW_ON_SOURCE, CAPTURED_FOLLOW_ON_SOURCE_V2, CAPTURED_FOLLOW_ON_SOURCES, UNVERIFIED_FOLLOW_ON_SOURCES, VERIFIED_FOLLOW_ON_SOURCES,
  hasStoredFollowOnLink, isUnverifiedFollowOnLink, verifiedFollowOnPins, withholdUnverifiedFollowOn,
} from './unverified-follow-on';

const parent: FollowOnParentRecord & { awarding_agency: string } = {
  piid: '1630J119C0004', incumbent_name: 'CAREER SYSTEMS DEVELOPMENT CORPORATION', incumbent_uei: 'V6JEP5H4PGM8', incumbent_parent_uei: null,
  naics_code: '611519', psc_code: 'U006', awarding_sub_agency: 'Office of the Assistant Secretary for Administration and Management',
  awarding_office: null, description: 'OPERATIONS OF THE PENOBSCOT JOB CORPS CENTER', place_of_performance_state: 'ME',
  period_of_performance_current_end: '2024-04-30', awarding_agency: 'Department of Labor',
};
const match: FollowOnMatch = {
  outcome: 'lost', similarity: 0.8, family: null, reasons: ['test'], runner_up: null,
  award: {
    piid: '1605JE24C0011', recipient_name: 'ARBOR E & T LLC', recipient_uei: 'MSYFSPW9KMD3', start: '2024-04-01', end: '2027-04-30', amount: 40_000_000,
    description: 'OPERATION OF THE PENOBSCOT JOB CORPS CENTER', awarding_office: null, place_state: 'ME', naics_code: '611519', psc_code: 'U006',
    source_url: 'https://www.usaspending.gov/award/CONT_AWD_1605JE24C0011',
  },
};

describe('the fixed finder writes its own source (step 1)', () => {
  it('a new follow-on row carries usaspending_followon_v2, not the legacy label', () => {
    const row = followOnRow(parent, match, '2015-01-01T00:00:00Z');
    expect(row?.data_source).toBe('usaspending_followon_v2');
    expect(row?.data_source).toBe(CAPTURED_FOLLOW_ON_SOURCE_V2);
    expect(row?.data_source).not.toBe(CAPTURED_FOLLOW_ON_SOURCE);
  });

  it('v2 is a captured follow-on source and stays UNVERIFIED (verification is Eric\'s step 3)', () => {
    expect(CAPTURED_FOLLOW_ON_SOURCES).toEqual(['usaspending_followon', 'usaspending_followon_v2']);
    expect(UNVERIFIED_FOLLOW_ON_SOURCES).toContain('usaspending_followon_v2');
    expect(VERIFIED_FOLLOW_ON_SOURCES).toEqual([]);
  });

  it('the guard withholds a v2 link and its provenance label, exactly like a legacy one', () => {
    const row = { ...followOnRow(parent, match, '2015-01-01T00:00:00Z')!, naics_code: '611519' };
    expect(hasStoredFollowOnLink(row)).toBe(true);
    expect(isUnverifiedFollowOnLink(row)).toBe(true);
    const shown = withholdUnverifiedFollowOn(row) as Record<string, unknown>;
    expect(shown.predecessor_piid).toBeUndefined();
    expect(shown.followon_captured_at).toBeUndefined();
    expect(shown.data_source).toBeNull();
    // A v2-labelled row with its link fields already stripped is still recognised as a captured follow-on.
    expect(hasStoredFollowOnLink({ data_source: 'usaspending_followon_v2' })).toBe(true);
  });

  it('legacy rows are untouched by this change, and no captured pin is force-merged onto the map', () => {
    const legacy = { contract_id: 'X', data_source: 'usaspending_followon', predecessor_piid: 'P' };
    expect(isUnverifiedFollowOnLink(legacy)).toBe(true);
    expect((withholdUnverifiedFollowOn(legacy) as Record<string, unknown>).data_source).toBeNull();
    expect(verifiedFollowOnPins([legacy, { ...legacy, data_source: 'usaspending_followon_v2' }])).toEqual([]);
  });
});
