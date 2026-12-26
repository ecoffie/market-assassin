/** App route (rule 9): the same warehouse fallback and quick-refusal retry as MCP get_award_detail (2026-12-23). */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ resolve: vi.fn(), detail: vi.fn() }));
vi.mock('@/lib/usaspending/award-detail', () => ({ resolvePiidToIdChecked: h.resolve }));
vi.mock('@/lib/usaspending/award-warehouse', () => ({
  fetchAwardDetailOrWarehouse: h.detail, INTERACTIVE_PIID_SEARCH_BUDGET_MS: 12_000, RETRY_REFUSAL_WITHIN_MS: 4_000,
}));
vi.mock('@/lib/usaspending/award-detail-context', () => ({ buildRecordChecksBlock: () => null, fetchParentAwardContext: async () => null }));
vi.mock('@/lib/dod-contracts/timed-check', () => ({ timedAnnouncementForAward: async () => ({ check: 'not_applicable' }), timedResolveAnnounced: vi.fn() }));
import { GET } from './route';

const get = (q: string) => GET(new NextRequest(`https://x.test/api/app/award-detail?${q}`));
const found = { state: 'found', value: 'CONT_AWD_X', candidate: null, matched: 1 };
beforeEach(() => { h.resolve.mockReset(); h.detail.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('/api/app/award-detail when USAspending does not answer', () => {
  it('returns the warehouse award labelled, and asks live again next time (not cached)', async () => {
    h.detail.mockResolvedValue({ state: 'found', value: { generatedId: 'CONT_AWD_W', dataSource: 'mindy_warehouse', dataAsOf: '2025-06-09' } });
    const body = await (await get('id=CONT_AWD_W')).json();
    expect(body).toMatchObject({ success: true, detail: { dataSource: 'mindy_warehouse', dataAsOf: '2025-06-09' } });
    await get('id=CONT_AWD_W');
    expect(h.detail).toHaveBeenCalledTimes(2);
  });
  it('retries a refused search once', async () => {
    h.resolve.mockResolvedValueOnce({ state: 'unavailable', reason: 'search HTTP 403' }).mockResolvedValueOnce(found);
    h.detail.mockResolvedValue({ state: 'found', value: { generatedId: 'CONT_AWD_X' } });
    expect((await get('piid=SYNTH1')).status).toBe(200);
    expect(h.resolve).toHaveBeenCalledTimes(2);
  });
  it('does not retry a timeout; it stays unavailable (503), never "not found"', async () => {
    h.resolve.mockResolvedValue({ state: 'unavailable', reason: 'search error: timed out', timedOut: true });
    expect((await get('piid=SYNTH1')).status).toBe(503);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });
});
