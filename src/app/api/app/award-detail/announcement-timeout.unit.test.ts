/**
 * A DoD announcement check that never answers must not hold the route past its time limit: the award comes back with the
 * check "unavailable" (and the next open retries), never a platform 504.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ checks: 0 }));

vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
vi.mock('@/lib/usaspending/award-detail-context', () => ({
  buildRecordChecksBlock: vi.fn(() => null),
  fetchParentAwardContext: vi.fn(async () => null),
}));
vi.mock('@/lib/dod-contracts/lookup', () => ({
  ANNOUNCED_NOT_IN_COPY_LABEL: 'x', ANNOUNCED_SOURCE_TAG: 'dod_contract_announcements',
  defaultDodAwardsSource: vi.fn(() => ({})),
  resolveAnnouncedForContract: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/lib/dod-contracts/award-fill', () => ({
  announcementForAward: vi.fn(() => { state.checks += 1; return new Promise(() => {}); }),
  isDefenseAward: vi.fn(() => true),
}));

import { awardRow, awardTable } from '@/lib/awards/__fixtures__/fake-award-table';
import { GET } from './route';

const STORED = ['AWD-HANG-1'].map((contract_id) => awardRow({ contract_id, piid: 'N0002426C7001', awarding_agency: 'Department of Defense' }));

describe('award detail: a hung DoD check answers "unavailable" inside the time limit', () => {
  beforeEach(() => { awardTable.reset(STORED); state.checks = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('returns the award with the check unavailable, and retries it on the next open', async () => {
    const t0 = Date.now();
    const a = await (await GET(new NextRequest('https://x.test/api/app/award-detail?id=AWD-HANG-1'))).json();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(a.success).toBe(true);
    expect(a.announcement?.check).toBe('unavailable');
    await GET(new NextRequest('https://x.test/api/app/award-detail?id=AWD-HANG-1'));
    expect(state.checks).toBe(2);
  }, 10_000);

  it('a hung announced-award fallback reads unavailable, never a plain not found', async () => {
    const res = await GET(new NextRequest('https://x.test/api/app/award-detail?piid=N0002426C9999&announced=1'));
    const body = await res.json();
    expect(body.announced_check).toBe('unavailable');
  }, 10_000);
});
