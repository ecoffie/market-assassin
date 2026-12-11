/**
 * get_award_detail result state when there is no USAspending record (post-merge Codex finding on #3192).
 * An announced award comes back with grounded=false (no record was fetched). Through the shared result contract that
 * read as result_state "none_found", which Ask Mindy treats as a verified zero, while the award sat in the response.
 * Each case runs the tool result through `annotateResultContract`, the step `runMcpTool` applies.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const resolve = vi.fn();
const fetchDetail = vi.fn();
vi.mock('@/lib/usaspending/award-detail', () => ({
  resolvePiidToIdChecked: (...a: unknown[]) => resolve(...a),
  fetchAwardDetailChecked: (...a: unknown[]) => fetchDetail(...a),
}));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

import { getAwardDetail } from './award-detail';
import { annotateResultContract, isVerifiedNone } from '@/lib/mcp/result-contract';
import type { DodAwardDbRow, DodAwardsSource } from '@/lib/dod-contracts/lookup';

const NOW = new Date('2026-12-10T15:00:00Z');
const AWARD: DodAwardDbRow = {
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', ordinal: 52,
  raw_text: 'Sample Federal Services, Newtown Square, Pennsylvania, has been awarded a maximum $903,000,000 indefinite-delivery/indefinite-quantity contract for cloud services. (SP4701-26-D-0035)',
  parse_status: 'parsed', contractors: [{ name: 'Sample Federal Services', small_business: false, location: 'Newtown Square, Pennsylvania' }],
  multiple_award: false, amount_usd: 903000000, action: 'award', contract_numbers: ['SP4701-26-D-0035'], primary_contract_number: 'SP4701-26-D-0035',
  modification_number: null, work_locations: null, completion_date: '2027-09-29', contracting_activity: 'Defense Logistics Agency Information Operations',
  competed: false, offers_received: null, obligated_at_award_usd: null,
};
const source = (rows: DodAwardDbRow[] | Error): DodAwardsSource => ({
  byContractNumbers: async () => { if (rows instanceof Error) throw rows; return rows; },
  search: async () => [],
});
const run = async (piid: string, rows: DodAwardDbRow[] | Error) => {
  const r = await getAwardDetail({ piid }, { now: NOW, announcedSource: source(rows) });
  return annotateResultContract(r as unknown as Record<string, unknown>, { piid }, null) as unknown as typeof r & {
    _meta: typeof r._meta & { result_state: string; ignored_args: unknown[] };
  };
};

beforeEach(() => {
  resolve.mockReset().mockResolvedValue({ state: 'not_found' });
  fetchDetail.mockReset();
});

describe('get_award_detail result state without a USAspending record', () => {
  it('an announced award is returned: result_state "results", never a verified zero', async () => {
    const r = await run('SP470126D0035', [AWARD]);
    expect(r.announced_award?.contract_number).toBe('SP4701-26-D-0035');
    expect(r._meta.grounded).toBe(false); // no award record was fetched; the billing label is unchanged
    expect(r._meta.result_state).toBe('results');
    expect(isVerifiedNone(r._meta)).toBe(false);
  });

  it('only a modification referencing the contract: "partial" with a reason, never a verified zero', async () => {
    const mod: DodAwardDbRow = { ...AWARD, action: 'modification', modification_number: 'P00004', amount_usd: 12500000 };
    const r = await run('SP470126D0035', [mod]);
    expect(r.announced_award).toBeUndefined();
    expect(r.related_announced_actions).toHaveLength(1);
    expect(r._meta.result_state).toBe('partial');
    expect(r._meta.incomplete_reason).toMatch(/only announced modifications or orders/);
    expect(isVerifiedNone(r._meta)).toBe(false);
  });

  it('the announcement check failed: "unavailable", never a verified zero', async () => {
    const r = await run('FA861526C9999', new Error('relation "public.dod_contract_awards" does not exist'));
    expect(r._meta.announced_award_check).toBe('unavailable');
    expect(r._meta.result_state).toBe('unavailable');
    expect(isVerifiedNone(r._meta)).toBe(false);
  });

  it('no record and no announcement: still a verified zero', async () => {
    const r = await run('FA861526C9999', []);
    expect(r._meta.announced_award_check).toBe('none_found');
    expect(r._meta.result_state).toBe('none_found');
    expect(isVerifiedNone(r._meta)).toBe(true);
  });

  it('USAspending unreachable: unavailable, as before (no announcement checked)', async () => {
    resolve.mockResolvedValue({ state: 'unavailable', reason: 'resolve HTTP 503' });
    const r = await run('SP470126D0035', [AWARD]);
    expect(r._meta.announced_award_check).toBe('not_checked');
    expect(r._meta.result_state).toBe('unavailable');
  });
});
