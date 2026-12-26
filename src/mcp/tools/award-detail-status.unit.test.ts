/**
 * R5: get_award_detail ships status / days_until_end / successor. A follow-on needs a live USAspending search, which a
 * request never makes, so successor is always `not_checked` and says so: never "none found".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

import { awardRow, awardTable } from '@/lib/awards/__fixtures__/fake-award-table';
import { getAwardDetail } from './award-detail';

const NOW = new Date('2026-11-13T15:00:00Z');
const PIID = 'N0018921F3006';
const ending = (end: string) => awardTable.reset([awardRow({ contract_id: `CONT_AWD_${PIID}_9700_-NONE-_-NONE-`, piid: PIID, awarding_agency: 'General Services Administration', period_of_performance_current_end: end })]);
const network = vi.fn(async () => { throw new Error('no network on a request'); });

beforeEach(() => { network.mockClear(); vi.stubGlobal('fetch', network); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('get_award_detail status + successor', () => {
  it.each([
    ['2026-07-31', 'expired', -105, /Follow-on awards were not checked.*not "none found"/],
    ['2029-01-01', 'active', 780, /more than 180 days remaining/],
  ])('ends %s → %s, dated, successor not_checked, no network call', async (end, status, days, note) => {
    ending(end);
    const r = await getAwardDetail({ piid: PIID }, { now: NOW });
    expect(r).toMatchObject({ status, days_until_end: days, status_basis: { end_date_used: end } });
    expect(r._meta).toMatchObject({ grounded: true, degraded: false, as_of: '2026-12-08T09:20:00+00:00' });
    expect(r.successor?.state).toBe('not_checked');
    expect(r.successor?.note).toMatch(note);
    expect(network).not.toHaveBeenCalled();
  });

  it('no award: status unknown, no successor', async () => {
    ending('2029-01-01');
    const r = await getAwardDetail({ piid: 'W912DY20C0001' }, { now: NOW });
    expect(r._meta.grounded).toBe(false);
    expect(r).toMatchObject({ status: 'unknown', days_until_end: null, successor: null });
  });
});
