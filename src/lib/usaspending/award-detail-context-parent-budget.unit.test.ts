/**
 * fetchParentAwardContext gives the detail fetch its own budget (PARENT_FETCH_TIMEOUT_MS, or the caller's timeoutMs),
 * not fetchAwardDetailChecked's default 5 s, so the inner retry never plans past the parent's time box.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fetchDetail = vi.hoisted(() => vi.fn());
vi.mock('@/lib/usaspending/award-detail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/usaspending/award-detail')>()),
  fetchAwardDetailChecked: (...a: unknown[]) => fetchDetail(...a),
}));

import { PARENT_FETCH_TIMEOUT_MS, clearParentAwardCache, fetchParentAwardContext } from './award-detail-context';

describe('fetchParentAwardContext: the detail fetch gets the parent budget', () => {
  beforeEach(() => {
    clearParentAwardCache();
    vi.stubEnv('MCP_EXTERNAL_CACHE', 'off');
    fetchDetail.mockReset().mockResolvedValue({ state: 'not_found' });
  });

  afterEach(() => { vi.unstubAllEnvs(); });

  it('passes PARENT_FETCH_TIMEOUT_MS as timeoutMs by default', async () => {
    await fetchParentAwardContext({ id: 'CONT_IDV_BUDGET_1', piid: 'BUDGET1' });
    expect(fetchDetail).toHaveBeenCalledTimes(1);
    expect(fetchDetail.mock.calls[0]![2]).toEqual({ timeoutMs: PARENT_FETCH_TIMEOUT_MS });
  });

  it("passes the caller's timeoutMs", async () => {
    await fetchParentAwardContext({ id: 'CONT_IDV_BUDGET_2', piid: 'BUDGET2' }, { timeoutMs: 1_234 });
    expect(fetchDetail.mock.calls[0]![2]).toEqual({ timeoutMs: 1_234 });
  });

  it('reports the detail fetch giving up on time as the parent timeout', async () => {
    fetchDetail.mockResolvedValue({ state: 'unavailable', reason: 'detail error: timed out after 3000ms', timedOut: true });
    const ctx = await fetchParentAwardContext({ id: 'CONT_IDV_BUDGET_3', piid: 'BUDGET3' }, { timeoutMs: 3_200 });
    expect(ctx).toMatchObject({ status: 'unknown', reason: 'unavailable: timeout after 3200ms' });
  });

  it('reports a slow non-timeout failure as that failure, however long it took', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      fetchDetail.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 10_000);
        return { state: 'unavailable', reason: 'detail HTTP 503' };
      });
      const ctx = await fetchParentAwardContext({ id: 'CONT_IDV_BUDGET_4', piid: 'BUDGET4' }, { timeoutMs: 3_200 });
      expect(ctx).toMatchObject({ status: 'unknown', reason: 'unavailable: detail HTTP 503' });
    } finally {
      vi.useRealTimers();
    }
  });
});
