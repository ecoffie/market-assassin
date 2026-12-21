/**
 * Reviewer B P3 on #3364: an unexpected throw in the announcement check returned null, which the route caches for an hour
 * as "not applicable" for a Defense award. A Defense award's failed check must read "unavailable" (and be retried).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ checks: 0, defense: 'yes' as 'yes' | 'no' | 'throws' }));

vi.mock('@/lib/usaspending/award-detail', () => ({
  fetchAwardDetailChecked: vi.fn(async (id: string) => ({ state: 'found', value: { generatedId: id, awardId: 'N0002426C7001', recordChecks: null, parentIdvId: null, parentIdvPiid: null } })),
  resolvePiidToIdChecked: vi.fn(async () => ({ state: 'not_found', matched: 0 })),
}));
vi.mock('@/lib/usaspending/award-detail-context', () => ({
  buildRecordChecksBlock: vi.fn(() => null),
  fetchParentAwardContext: vi.fn(async () => null),
}));
vi.mock('@/lib/dod-contracts/lookup', () => ({
  ANNOUNCED_NOT_PUBLISHED_LABEL: 'x', ANNOUNCED_SOURCE_TAG: 'dod_contract_announcements',
  defaultDodAwardsSource: vi.fn(() => ({})),
  resolveAnnouncedForContract: vi.fn(),
}));
vi.mock('@/lib/dod-contracts/award-fill', () => ({
  announcementForAward: vi.fn(async () => { state.checks += 1; throw new Error('boom'); }),
  isDefenseAward: vi.fn(() => {
    if (state.defense === 'throws') throw new Error('bad detail');
    return state.defense === 'yes';
  }),
}));

import { GET } from './route';

const open = (id: string) => GET(new NextRequest(`https://x.test/api/app/award-detail?id=${id}`));
const UNAVAILABLE = { check: 'unavailable', matched: null, fields: [], related: [], note: 'The DoD contract announcements could not be checked right now.', source: 'dod_contract_announcements' };

describe('award detail: an unexpected announcement-check failure on a Defense award is "unavailable", never "not applicable"', () => {
  beforeEach(() => { state.checks = 0; state.defense = 'yes'; vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('a Defense award reports the unavailable block and is retried on the next open', async () => {
    const a = await (await open('AWD-CATCH-1')).json();
    expect(a.announcement).toEqual(UNAVAILABLE);
    const b = await (await open('AWD-CATCH-1')).json();
    expect(state.checks).toBe(2);
    expect(b.announcement).toEqual(UNAVAILABLE);
  });

  it('when the Defense test itself throws, the check is unavailable (unknown is never "not applicable")', async () => {
    state.defense = 'throws';
    const a = await (await open('AWD-CATCH-2')).json();
    expect(a.announcement).toEqual(UNAVAILABLE);
  });

  it('a non-Defense award has no announcement block', async () => {
    state.defense = 'no';
    const a = await (await open('AWD-CATCH-3')).json();
    expect(a.announcement).toBeUndefined();
  });
});
