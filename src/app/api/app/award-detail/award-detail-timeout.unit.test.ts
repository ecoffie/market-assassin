/**
 * Regression test: /api/app/award-detail must time-box the main award-detail
 * fetch (fetchAwardDetailChecked) so a stalled USAspending response returns the
 * route's own 504 — not the platform's FUNCTION_INVOCATION_TIMEOUT at 20 s.
 *
 * Before the fix, fetchAwardDetail(id) on the uncached path had no timeout of
 * its own. PR #3473 bounded only the parent-award lookup (fetchParentAwardContext),
 * not the award itself.  On main this test hangs (the mocked fetch never settles)
 * and times out; with the fix the AbortController race fires and the route
 * returns 504 with a clear message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// fetchAwardDetailChecked never resolves — simulates a hung USAspending call.
vi.mock('@/lib/usaspending/award-detail', () => ({
  resolvePiidToId: vi.fn(async () => null),
  fetchAwardDetail: vi.fn(() => new Promise(() => {})),
  fetchAwardDetailChecked: vi.fn(() => new Promise(() => {})),
}));

vi.mock('@/lib/usaspending/award-detail-context', async (orig) => ({
  ...(await orig<typeof import('@/lib/usaspending/award-detail-context')>()),
  fetchParentAwardContext: vi.fn(async () => null),
  buildRecordChecksBlock: vi.fn(() => null),
}));

vi.mock('@/lib/dod-contracts/lookup', async (orig) => ({
  ...(await orig<typeof import('@/lib/dod-contracts/lookup')>()),
  resolveAnnouncedForContract: vi.fn(async () => ({ check: 'unavailable' })),
}));

import { GET } from './route';

beforeEach(() => {
  // Fake only setTimeout/clearTimeout — leave Date real so cache TTL math is unaffected.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('award-detail route: child fetch timeout', () => {
  it('returns 504 when the award detail fetch exceeds the timeout instead of hanging to the platform limit', async () => {
    const url = 'https://getmindy.ai/api/app/award-detail?id=CONT_AWD_W912HQ23C0007_9700_-NONE-_-NONE-';
    const req = { nextUrl: new URL(url) } as never;
    const promise = GET(req);

    // Advance past the 15 s timeout (fake time — real elapsed is ~0).
    vi.advanceTimersByTime(16_000);

    const res = await promise;
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/too long|timeout|unavailable/i);
  }, 5_000);
});
