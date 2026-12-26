/**
 * The route hands the DoD check's time box signal to the production source, so a check that runs past its box has its
 * Supabase queries cancelled instead of left running in the background.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ signals: [] as Array<AbortSignal | undefined> }));

vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
vi.mock('@/lib/usaspending/award-detail-context', () => ({
  buildRecordChecksBlock: vi.fn(() => null),
  fetchParentAwardContext: vi.fn(async () => null),
}));
vi.mock('@/lib/dod-contracts/lookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/dod-contracts/lookup')>()),
  defaultDodAwardsSource: vi.fn((opts?: { signal?: AbortSignal }) => {
    state.signals.push(opts?.signal);
    return { byContractNumbers: () => new Promise(() => {}), search: () => new Promise(() => {}) };
  }),
}));

import { awardRow, awardTable } from '@/lib/awards/__fixtures__/fake-award-table';
import { GET } from './route';

const STORED = ['AWD-ABORT-1'].map((contract_id) => awardRow({ contract_id, piid: 'N0002426C7001', awarding_agency: 'Department of Defense' }));

describe('award detail: the DoD check signal reaches the source', () => {
  beforeEach(() => { awardTable.reset(STORED); state.signals = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('announcement beside a record: the source gets the box signal, aborted when the box runs out', async () => {
    const body = await (await GET(new NextRequest('https://x.test/api/app/award-detail?id=AWD-ABORT-1'))).json();
    expect(body.announcement?.check).toBe('unavailable');
    expect(state.signals).toHaveLength(1);
    expect(state.signals[0]).toBeInstanceOf(AbortSignal);
    expect(state.signals[0]!.aborted).toBe(true);
  }, 10_000);

  it('announced-award fallback: the source gets the box signal, aborted when the box runs out', async () => {
    const body = await (await GET(new NextRequest('https://x.test/api/app/award-detail?piid=N0002426C9998&announced=1'))).json();
    expect(body.announced_check).toBe('unavailable');
    expect(state.signals).toHaveLength(1);
    expect(state.signals[0]!.aborted).toBe(true);
  }, 10_000);
});
