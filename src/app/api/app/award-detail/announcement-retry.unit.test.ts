/**
 * Codex P2 on #3364: when the DoD announcement check is unavailable, the award detail was cached for an hour with no
 * announcement, so reopening the drawer neither retried the check nor showed "unavailable" again. A failed check must
 * be retried on the next open; a successful one is cached.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ checks: 0, outcomes: [] as Array<'unavailable' | 'matched'> }));

vi.mock('@/lib/usaspending/award-detail', () => ({
  // The route reads the checked API (#3465): a found award arrives as { state: 'found', value }.
  fetchAwardDetailChecked: vi.fn(async (id: string) => ({ state: 'found', value: { generatedId: id, awardId: 'W912DR26DA026', recordChecks: null, parentIdvId: null, parentIdvPiid: null } })),
  resolvePiidToIdChecked: vi.fn(async () => ({ state: 'not_found', matched: 0 })),
}));
vi.mock('@/lib/usaspending/award-detail-context', () => ({
  buildRecordChecksBlock: vi.fn(() => null),
  fetchParentAwardContext: vi.fn(async () => null),
}));
vi.mock('@/lib/dod-contracts/lookup', () => ({
  ANNOUNCED_NOT_PUBLISHED_LABEL: 'x', ANNOUNCED_SOURCE_TAG: 'y',
  defaultDodAwardsSource: vi.fn(() => ({})),
  resolveAnnouncedForContract: vi.fn(),
}));
vi.mock('@/lib/dod-contracts/award-fill', () => ({
  announcementForAward: vi.fn(async () => {
    state.checks += 1;
    const o = state.outcomes.shift() ?? 'matched';
    return o === 'unavailable' ? { check: 'unavailable' } : { check: 'matched', fields: [] };
  }),
}));

import { GET } from './route';

const open = (id: string) => GET(new NextRequest(`https://x.test/api/app/award-detail?id=${id}`));

describe('award detail: an unavailable DoD announcement check is retried, not cached as "none" (Codex P2 on #3364)', () => {
  beforeEach(() => { state.checks = 0; state.outcomes = []; });

  it('first open unavailable → second open retries and shows the block', async () => {
    state.outcomes = ['unavailable', 'matched'];
    const a = await (await open('AWD-RETRY-1')).json();
    expect(a.announcement).toEqual({ check: 'unavailable' });
    const b = await (await open('AWD-RETRY-1')).json();
    expect(state.checks).toBe(2);
    expect(b.cached).toBe(true);
    expect(b.announcement).toEqual({ check: 'matched', fields: [] });
  });

  it('still unavailable on reopen → "unavailable" is reported again, never silently dropped', async () => {
    state.outcomes = ['unavailable', 'unavailable'];
    await open('AWD-RETRY-2');
    const b = await (await open('AWD-RETRY-2')).json();
    expect(state.checks).toBe(2);
    expect(b.announcement).toEqual({ check: 'unavailable' });
  });

  it('a successful check is cached: reopening does not query again', async () => {
    state.outcomes = ['matched'];
    await open('AWD-RETRY-3');
    await open('AWD-RETRY-3');
    expect(state.checks).toBe(1);
  });
});
