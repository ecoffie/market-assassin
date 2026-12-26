/**
 * MCP get_award_detail time-boxes its DoD checks like the app route (rule 9): a check that never answers reads as
 * `unavailable` inside the box, never a hung tool call and never "nothing announced".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const read = vi.fn();
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));
vi.mock('@/lib/usaspending/award-detail-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/usaspending/award-detail-context')>()),
  fetchParentAwardContext: vi.fn(async () => null),
}));

const defaultSource = vi.hoisted(() => vi.fn());
vi.mock('@/lib/dod-contracts/lookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/dod-contracts/lookup')>()),
  defaultDodAwardsSource: (...a: unknown[]) => defaultSource(...a),
}));

import { getAwardDetail } from './award-detail';
import { DOD_CHECK_TIMEOUT_MS } from '@/lib/dod-contracts/timed-check';
import type { DodAwardsSource } from '@/lib/dod-contracts/lookup';

const NOW = new Date('2025-06-01T12:00:00Z');
const RECORD = {
  awardId: 'W912DW26FA095', generatedId: 'CONT_AWD_W912DW26FA095', description: '', recipientName: 'ACME FEDERAL LLC',
  awardingAgency: 'Department of Defense', obligated: 1, ceiling: 1, popStart: '2024-09-29', popEnd: null, popPotentialEnd: null,
  popCity: null, popState: null, popCountry: null,
};
const hung: DodAwardsSource = { byContractNumbers: () => new Promise(() => {}), search: () => new Promise(() => {}) };

describe('get_award_detail: a hung DoD check reads unavailable inside the time box', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    read.mockReset();
  });

  it('announcement beside a record', async () => {
    read.mockResolvedValue({ state: 'found', matched: 1, asOf: '2026-12-08', note: null, award: { ...RECORD } });
    const t0 = Date.now();
    const r = await getAwardDetail({ piid: RECORD.awardId }, { now: NOW, read, announcedSource: hung });
    expect(Date.now() - t0).toBeLessThan(DOD_CHECK_TIMEOUT_MS + 2_000);
    expect(r.award).toBeTruthy();
    expect(r.dod_announcement?.check).toBe('unavailable');
  }, 10_000);

  it('announced award when the copy has no record', async () => {
    read.mockResolvedValue({ state: 'not_in_copy', asOf: '2026-12-08' });
    const t0 = Date.now();
    const r = await getAwardDetail({ piid: 'N0002426C9997' }, { now: NOW, read, announcedSource: hung });
    expect(Date.now() - t0).toBeLessThan(DOD_CHECK_TIMEOUT_MS + 2_000);
    expect(r._meta.announced_award_check).toBe('unavailable');
    expect(r._meta.result_state).toBe('unavailable');
    expect(r.announced_award).toBeUndefined();
  }, 10_000);

  it("production wiring: the box's signal reaches defaultDodAwardsSource and is aborted when the box runs out", async () => {
    const signals: AbortSignal[] = [];
    defaultSource.mockReset().mockImplementation((opts?: { signal?: AbortSignal }) => {
      if (opts?.signal) signals.push(opts.signal);
      return hung;
    });
    read.mockResolvedValue({ state: 'found', matched: 1, asOf: '2026-12-08', note: null, award: { ...RECORD } });
    const r = await getAwardDetail({ piid: RECORD.awardId }, { now: NOW, read });
    expect(r.dod_announcement?.check).toBe('unavailable');
    expect(defaultSource).toHaveBeenCalled();
    expect(signals.length).toBe(defaultSource.mock.calls.length);
    expect(signals.every((s) => s.aborted)).toBe(true);
  }, 10_000);
});
