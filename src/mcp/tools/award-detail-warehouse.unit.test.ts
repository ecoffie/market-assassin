/**
 * Warehouse backup (2019-12-24), same decision as the app's award panel (rule 9): when live USAspending does not
 * answer, get_award_detail returns the award from Mindy's weekly copy as warehouse_award, stays degraded (free, retry)
 * and never says the award does not exist.
 */
import { describe, it, expect, vi } from 'vitest';
import { classifyBillingOutcome } from '@/lib/mcp/credit-integrity';
import type { WarehouseAwardDeps } from '@/lib/usaspending/warehouse-award';

const PIID = '77344421F0104';
const ID = 'CONT_AWD_77344421F0104_7300_47QTCK18D0040_4732';
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

const deps = (found: boolean): WarehouseAwardDeps => ({
  byPiid: vi.fn(async () => ({ rows: found ? [{ award_id: ID }] : [], unknown: false })),
  byId: vi.fn(async () => ({
    rows: [{ award_id: ID, piid: PIID, recipient_name: 'ACME FEDERAL LLC', recipient_uei: null, obligation_amount: 1500000, action_date: '2019-11-02', pop_start_date: null, pop_end_date: '2027-09-29', awarding_agency: null, awarding_sub_agency: null, awarding_office: null, naics_description: null, psc_description: null, description: null }],
    unknown: false,
  })),
  loadedAt: vi.fn(async () => '2019-12-21T06:00:00Z'),
});

async function run(warehouseDeps: WarehouseAwardDeps, aiHint = false) {
  vi.resetModules();
  if (aiHint) vi.stubEnv('MCP_ENABLE_AI_HINT', 'true');
  vi.stubGlobal('fetch', vi.fn(async () => json(503, {})));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { getAwardDetail } = await import('./award-detail');
    return await getAwardDetail({ piid: PIID }, { now: new Date('2019-12-24T12:00:00Z'), warehouseDeps, announcedSource: null });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}

describe('get_award_detail — warehouse backup when USAspending does not answer', () => {
  it('returns the weekly-copy award by the bare contract number, degraded and not billed', async () => {
    const out = await run(deps(true));
    expect(out.award).toBeNull();
    expect(out.warehouse_award).toMatchObject({ state: 'found', award: { recipientName: 'ACME FEDERAL LLC', obligated: 1500000, popEnd: '2027-09-29' }, loaded_at: '2019-12-21T06:00:00Z', one_award_per_number: true });
    // Chat reads warehouse_award itself, hints on or off: the amount is obligated to date, never a ceiling.
    const found = out.warehouse_award as { summary?: string };
    expect(found.summary).toBe('ACME FEDERAL LLC. $1,500,000.00 obligated to date (not the ceiling; the ceiling is not in Mindy’s copy). Current end date Sep 29, 2027. Newest transaction Nov 2, 2019. From Mindy’s weekly copy of USAspending, loaded Dec 21, 2019.');
    expect(out._meta).toMatchObject({ grounded: false, degraded: true, result_state: 'partial', incomplete_reason: 'live_usaspending_unavailable', announced_award_check: 'not_checked' });
    expect(classifyBillingOutcome(out)).toBe('nonbillable_system_failure');
  });

  it('with hints on, the summary names the copy and its load date, and never says no such award', async () => {
    const out = await run(deps(true), true);
    expect(out._ai_hint?.summary).toContain('loaded Dec 21, 2019');
    expect(out._ai_hint?.summary).toMatch(/Ceiling, parent vehicle and potential end date are not in the copy/);
    expect(out._ai_hint?.summary).toContain('$1,500,000.00 obligated to date (not the ceiling');
    expect(out._ai_hint?.summary).toContain('Newest transaction Nov 2, 2019');
    expect(out._ai_hint?.summary).not.toMatch(/No USASpending award matched/);
  });

  it('a number the copy lacks stays a degraded "retry", never no_result', async () => {
    const out = await run(deps(false), true);
    expect(out.warehouse_award?.state).toBe('not_in_warehouse');
    expect(out._meta.result_state).toBeUndefined();
    expect(out._ai_hint?.summary).toMatch(/could not be reached/);
  });
});
