/**
 * Track B1 step 4: the app's award detail (/api/app/award-detail?announced=1) and the MCP get_award_detail tool show the
 * SAME announced Defense award for the same contract numbers, labelled "announced, not in our copy of the award record",
 * never a confirmed zero. Both run resolveAnnouncedForContract (rule 9).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DodAwardDbRow, DodAwardsSource } from '@/lib/dod-contracts/lookup';

// The award copy has none of these contract numbers.
vi.mock('@/lib/supabase/server-clients', async (orig) => ({
  ...(await orig<object>()),
  getReadClient: (await import('@/lib/awards/__fixtures__/fake-award-table')).fakeReadClient,
}));
const source = vi.hoisted(() => ({ current: null as DodAwardsSource | null }));
vi.mock('@/lib/dod-contracts/lookup', async (orig) => ({
  ...(await orig<typeof import('@/lib/dod-contracts/lookup')>()),
  defaultDodAwardsSource: () => source.current,
}));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: { aiHint: false } }));

import { awardRow, awardTable } from '@/lib/awards/__fixtures__/fake-award-table';
import { GET } from './route';
import { getAwardDetail } from '@/mcp/tools/award-detail';
import { ANNOUNCED_NOT_IN_COPY_LABEL } from '@/lib/dod-contracts/lookup';

const row = (over: Partial<DodAwardDbRow>): DodAwardDbRow => ({
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', ordinal: 1,
  raw_text: 'x', parse_status: 'parsed', contractors: [], multiple_award: false, amount_usd: null, action: 'award', contract_numbers: [],
  primary_contract_number: null, modification_number: null, work_locations: null, completion_date: null, contracting_activity: null,
  competed: null, offers_received: null, obligated_at_award_usd: null, ...over,
});
// Public contract numbers from DoD daily announcements.
const SAP = row({
  raw_text: 'SAP National Security Services ... maximum $903,000,000 ... cloud services. (SP4701-26-D-0035)',
  contractors: [{ name: 'SAP National Security Services', small_business: false, location: 'Newtown Square, Pennsylvania' }],
  amount_usd: 903000000, contract_numbers: ['SP4701-26-D-0035'], primary_contract_number: 'SP4701-26-D-0035',
  completion_date: '2027-09-29', contracting_activity: 'Defense Logistics Agency Information Operations',
});
const MULTI = row({
  id: 'c'.repeat(32), announcement_date: '2026-11-20', component: 'AIR FORCE', multiple_award: true, amount_usd: 15000000000,
  raw_text: 'Alpha Co; Beta Co ... share a $15,000,000,000 ceiling (FA8903-27-D-0002; FA8903-27-D-0003)',
  contractors: [{ name: 'Alpha Co', small_business: false, location: null }, { name: 'Beta Co', small_business: true, location: null }],
  contract_numbers: ['FA8903-27-D-0002', 'FA8903-27-D-0003'], primary_contract_number: 'FA8903-27-D-0002', contracting_activity: 'Air Force Civil Engineer Center',
});
const MOD = row({
  id: 'd'.repeat(32), announcement_date: '2026-12-01', component: 'NAVY', action: 'modification', amount_usd: 12000000,
  raw_text: 'Gamma Co ... modification (P00012) to previously awarded contract N00024-21-C-5100 ...',
  contractors: [{ name: 'Gamma Co', small_business: false, location: null }], contract_numbers: ['N00024-21-C-5100'],
  primary_contract_number: 'N00024-21-C-5100', modification_number: 'P00012',
});
const fake = (rows: DodAwardDbRow[] | Error): DodAwardsSource => ({
  byContractNumbers: async (c) => {
    if (rows instanceof Error) throw rows;
    const want = new Set(c.map((x) => x.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
    return rows.filter((r) => r.contract_numbers.some((n) => want.has(n.replace(/[^A-Z0-9]/gi, '').toUpperCase())));
  },
  search: async () => [],
});
const app = async (piid: string, announced = true) => {
  const res = await GET({ nextUrl: new URL(`https://x.test/api/app/award-detail?piid=${encodeURIComponent(piid)}${announced ? '&announced=1' : ''}`) } as never);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => { awardTable.reset([awardRow()]); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T15:00:00Z')); source.current = fake([SAP, MULTI, MOD]); });
afterEach(() => { vi.useRealTimers(); });

describe('announced awards: app and connector show the same award', () => {
  for (const piid of ['SP470126D0035', 'FA8903-27-D-0002', 'FA8903-27-D-0003']) {
    it(`${piid}: same announced award on both surfaces, labelled announced`, async () => {
      const a = await app(piid);
      const m = await getAwardDetail({ piid });
      expect(a.status).toBe(200);
      expect(a.body).toMatchObject({ success: true, detail: null });
      expect(a.body.announced.label).toBe(ANNOUNCED_NOT_IN_COPY_LABEL);
      expect(a.body.announced.result_state).toBe('results');
      expect(m._meta.result_state).toBe('results');
      expect(a.body.announced.award).toEqual(JSON.parse(JSON.stringify(m.announced_award)));
    });
  }

  it('a multiple-award row reports one shared ceiling, never a per-firm amount', async () => {
    const a = await app('FA8903-27-D-0003');
    expect(a.body.announced.award).toMatchObject({ multiple_award: true, shared_ceiling_usd: 15000000000, announced_amount_usd: null });
  });

  it('modification only: partial on both surfaces, no announced award, never a zero', async () => {
    const a = await app('N00024-21-C-5100');
    const m = await getAwardDetail({ piid: 'N00024-21-C-5100' });
    expect(a.status).toBe(200);
    expect(a.body.announced).toMatchObject({ award: null, result_state: 'partial' });
    expect(a.body.announced.related).toHaveLength(1);
    expect(m._meta.result_state).toBe('partial');
    expect(m.announced_award).toBeUndefined();
    expect(a.body.announced.incomplete_reason).toBe(m._meta.incomplete_reason);
  });

  it('check unavailable: the app says it could not check (404 with announced_check), never "not found" as a fact', async () => {
    source.current = fake(new Error('relation "dod_contract_awards" does not exist'));
    const a = await app('SP470126D0035');
    const m = await getAwardDetail({ piid: 'SP470126D0035' });
    expect(a.status).toBe(404);
    expect(a.body).toMatchObject({ success: false, announced_check: 'unavailable' });
    expect(m._meta.result_state).toBe('unavailable');
  });

  it('nothing announced: both say "not in the copy as of <date>", never that the award does not exist', async () => {
    const a = await app('W912DY20C0001');
    const m = await getAwardDetail({ piid: 'W912DY20C0001' });
    expect(a.status).toBe(404);
    expect(a.body).toMatchObject({ success: false, not_in_copy: true, as_of: '2026-12-08T09:20:00+00:00' });
    expect(a.body.error).toMatch(/^Not in the copy as of 2026-12-08\. .*does not mean the award does not exist/);
    expect(m._meta.source_note).toBe(a.body.error);
    expect(m._meta.as_of).toBe(a.body.as_of);
    expect(a.body.announced).toBeUndefined();
    expect(a.body.announced_check).toBeUndefined();
  });

  it('without announced=1 the route is unchanged for older callers (no announcement check)', async () => {
    const spy = vi.fn(async () => [SAP]);
    source.current = { byContractNumbers: spy, search: async () => [] };
    const a = await app('SP470126D0035', false);
    expect(a.status).toBe(404);
    expect(a.body.announced).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });
});
