/**
 * The warehouse fallback (2026-12-23): get_award_detail failed for most of a customer's top-10 contracts because live
 * USAspending was slow, although Mindy's BigQuery warehouse held the same awards.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchAwardDetailOrWarehouse, warehouseAwardDetail, warehouseCandidateForPiid } from './award-warehouse';
import { getAwardDetail } from '@/mcp/tools/award-detail';
import { announcementFields } from '@/lib/dod-contracts/award-fill';
import { classifyBillingOutcome } from '@/lib/mcp/credit-integrity';

const ID = 'CONT_AWD_SYNTH25F0013_9506_SYNTHV18D00JZ_4732';
const ROW = {
  award_id: ID, piid: 'SYNTH25F0013', recipient_uei: 'SYNTHUEI0001', recipient_name: 'SYNTHETIC FIRM LLC', recipient_city: 'FAIRFAX',
  recipient_state: 'VA', awarding_agency: 'Test Commission', awarding_sub_agency: 'Test Commission', awarding_office: 'TEST OFFICE',
  naics_code: '541519', naics_description: 'Other Computer Related Services', psc_code: 'DJ01', psc_description: 'IT SECURITY',
  set_aside: 'NO SET ASIDE USED.', obligation_amount: 650036.05, pop_start_date: '2023-10-01', pop_end_date: '2025-09-30',
  pop_state: 'VA', pop_city: 'FAIRFAX', pop_country: 'USA', description: 'SECURITY RENEWAL',
};
const deps = (rows: unknown[]) => ({ query: vi.fn(async () => rows) as never, lastModified: async () => '2025-06-09T05:00:00.000Z' });
const http = (status: number) => vi.fn(async () => ({ ok: status === 200, status, json: async () => ({ piid: 'SYNTH25F0013', recipient: { recipient_name: 'LIVE FIRM' } }) })) as unknown as typeof fetch;
const fromWarehouse = (id: string) => warehouseAwardDetail(id, deps([ROW]));

beforeEach(() => { vi.stubEnv('MCP_EXTERNAL_CACHE', 'off'); vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('warehouseAwardDetail', () => {
  it('returns the stored award, labelled, and leaves what the warehouse lacks unknown', async () => {
    const r = await fromWarehouse(ID);
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.value).toMatchObject({
      obligated: 650036.05, popEnd: '2025-09-30', parentIdvPiid: 'SYNTHV18D00JZ', parentIdvId: 'CONT_IDV_SYNTHV18D00JZ_4732',
      ceiling: 0, ceilingSource: 'not_reported', popPotentialEnd: null, dataSource: 'mindy_warehouse', dataAsOf: '2025-06-09',
    });
    expect(r.value.competition).toMatchObject({ class: 'unknown', offers_received: null });
    expect(r.value.notInWarehouse).toContain('offers received');
  });
  it('a missing obligation stays unknown, never 0', async () => {
    const r = await warehouseAwardDetail(ID, deps([{ ...ROW, obligation_amount: null }]));
    expect(r.state === 'found' && r.value.obligated).toBeNull();
  });
  it.each(['2012-03-01', null])('an award started before the warehouse begins (%s) has no total: the sum would be partial', async (start) => {
    const r = await warehouseAwardDetail(ID, deps([{ ...ROW, pop_start_date: start }]));
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.value.obligated).toBeNull();
    expect(r.value.currentValue).toBeNull();
    expect(r.value.notInWarehouse).toContain('total obligated');
  });
  it('a failed or hung query is unavailable, never not_found', async () => {
    expect((await warehouseAwardDetail(ID, { query: (async () => { throw new Error('quota'); }) as never, lastModified: async () => null })).state).toBe('unavailable');
    expect((await warehouseAwardDetail(ID, { query: (() => new Promise(() => {})) as never, lastModified: async () => null, timeoutMs: 30 })).state).toBe('unavailable');
  });
  it('a malformed id or number never reaches BigQuery', async () => {
    const d = deps([ROW]);
    expect((await warehouseAwardDetail("x' OR 1=1", d)).state).toBe('not_found');
    expect(await warehouseCandidateForPiid("x' OR 1=1", d)).toBeNull();
    expect(d.query).not.toHaveBeenCalled();
  });
});

describe('fetchAwardDetailOrWarehouse', () => {
  it('a live answer wins and the warehouse is not read', async () => {
    const w = vi.fn(fromWarehouse);
    const r = await fetchAwardDetailOrWarehouse(ID, http(200), { warehouse: w });
    expect(r.state === 'found' && r.value.recipientName).toBe('LIVE FIRM');
    expect(w).not.toHaveBeenCalled();
  });
  it('a live 404 is never overruled', async () => {
    const w = vi.fn(fromWarehouse);
    expect((await fetchAwardDetailOrWarehouse(ID, http(404), { warehouse: w })).state).toBe('not_found');
    expect(w).not.toHaveBeenCalled();
  });
  it.each([403, 503])('a live %s is answered from the warehouse', async (status) => {
    const r = await fetchAwardDetailOrWarehouse(ID, http(status), { warehouse: fromWarehouse });
    expect(r.state === 'found' && r.value.dataSource).toBe('mindy_warehouse');
  });
  it('one quick refusal is retried live before the weekly copy is used', async () => {
    let n = 0;
    const flaky = ((...a: Parameters<typeof fetch>) => (++n === 1 ? http(503) : http(200))(...a)) as unknown as typeof fetch;
    const r = await fetchAwardDetailOrWarehouse(ID, flaky, { warehouse: fromWarehouse });
    expect(r.state === 'found' && r.value.recipientName).toBe('LIVE FIRM');
    expect(n).toBe(2);
  });
  it('a slow live call starts one warehouse read beside it, and uses it when live runs out of time', async () => {
    const w = vi.fn(fromWarehouse);
    const hangs = (() => new Promise(() => {})) as unknown as typeof fetch;
    const r = await fetchAwardDetailOrWarehouse(ID, hangs, { warehouse: w, startMs: 10, timeoutMs: 60 });
    expect(r.state).toBe('found');
    expect(w).toHaveBeenCalledTimes(1);
  });
  it('both failing, or the warehouse not holding it, stays unavailable', async () => {
    expect((await fetchAwardDetailOrWarehouse(ID, http(503), { warehouse: async () => ({ state: 'unavailable', reason: 'x' }) })).state).toBe('unavailable');
    expect((await fetchAwardDetailOrWarehouse(ID, http(503), { warehouse: async () => ({ state: 'not_found' }) })).state).toBe('unavailable');
  });
});

describe('get_award_detail when USAspending does not answer', () => {
  const call = (input: Parameters<typeof getAwardDetail>[0], candidate = async () => null as never) => getAwardDetail(input, {
    now: new Date('2025-06-15T12:00:00Z'), fetcher: http(503), announcedSource: null, warehouse: { detail: fromWarehouse, candidate },
  });
  it('by id: returns the warehouse award with holder, vehicle, set-aside and dates, labelled and not charged', async () => {
    const r = await call({ id: ID });
    expect(r.award).toMatchObject({ recipientName: 'SYNTHETIC FIRM LLC', parentIdvPiid: 'SYNTHV18D00JZ', setAsideDescription: 'NO SET ASIDE USED.' });
    expect(r._meta).toMatchObject({ grounded: true, data_source: 'mindy_warehouse', warehouse_as_of: '2025-06-09', result_state: 'partial' });
    expect(r._meta.not_available).toContain('offers received');
    expect(classifyBillingOutcome(r)).toBe('nonbillable_system_failure');
    expect(r.successor?.state).toBe('not_checked'); // live follow-on search cannot run: never "none found"
  });
  it('by contract number: offers the stored award as an unconfirmed candidate, never as the award (#3465)', async () => {
    const candidate = (async (p: string) => warehouseCandidateForPiid(p, deps([{ award_id: ID, piid: 'SYNTH25F0013', recipient_name: 'SYNTHETIC FIRM LLC' }]))) as never;
    const r = await call({ piid: 'SYNTH25F0013' }, candidate);
    expect(r.award).toBeNull();
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates![0].generatedId).toBe(ID);
    expect(r.disambiguation).toContain('not confirmed');
    expect(r._meta).toMatchObject({ grounded: false, degraded: true });
    expect(classifyBillingOutcome(r)).toBe('nonbillable_system_failure');
  });
  it.each([{ parent_piid: 'OTHERVEHICLE1' }, { recipient: 'ZETA CORP' }, { recipient_uei: 'OTHERUEI0001' }, { agency: 'NAVY' }])('offers no candidate when %o contradicts it or cannot be checked', async (filter) => {
    const candidate = (async (p: string) => warehouseCandidateForPiid(p, deps([{ award_id: ID, piid: 'SYNTH25F0013', recipient_name: 'SYNTHETIC FIRM LLC' }]))) as never;
    const r = await call({ piid: 'SYNTH25F0013', ...filter }, candidate);
    expect(r.candidates).toBeUndefined();
    expect(r._meta.degraded).toBe(true);
  });
});

describe('announcementFields on a warehouse award', () => {
  it('does not call the offer count empty: the copy has none, the live record may', () => {
    const a = { description: '7 bids were received', offers_received: 7, contractors: [], corrections: [] } as never;
    const offers = (dataSource?: string) => announcementFields({ competition: { offers_received: null }, dataSource } as never, a).find((f) => f.field === 'offers');
    expect(offers()).toMatchObject({ official: null, filled: true });
    expect(offers('mindy_warehouse')).toMatchObject({ official: null, filled: false, note: expect.stringContaining('not available') });
  });
});
