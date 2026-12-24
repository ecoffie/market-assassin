/**
 * Warehouse backup for the award panel (2026-12-24): when live USAspending does not answer, the award comes from
 * Mindy's weekly copy with its load date. A bare contract number is enough. Missing fields stay missing (never 0), a
 * failed warehouse read is unavailable (never "not in the copy"), and a number resolved through piid_lookup says
 * that the copy keeps one award per number.
 */
import { describe, it, expect, vi } from 'vitest';
import { warehouseAwardFallback, warehouseLabel, type WarehouseAwardDeps, type WarehouseRow } from './warehouse-award';

const NOW = new Date('2026-12-24T12:00:00Z');
const LOADED = '2026-12-21T06:00:00Z';
const ID = 'CONT_AWD_77344421F0104_7300_47QTCK18D0040_4732';
const ROW: WarehouseRow = {
  award_id: ID, piid: '77344421F0104', recipient_name: 'ACME FEDERAL LLC', recipient_uei: 'ABCDEF123456',
  obligation_amount: '1250000.5', action_date: '2026-11-02', pop_start_date: '2021-09-30', pop_end_date: '2027-09-29',
  awarding_agency: 'Department of the Interior', awarding_sub_agency: 'Bureau of Reclamation', awarding_office: 'DOI BOR',
  naics_description: null, psc_description: null, description: 'IT SUPPORT',
};

function deps(o: Partial<WarehouseAwardDeps> = {}): WarehouseAwardDeps {
  return {
    byId: vi.fn(async () => ({ rows: [ROW], unknown: false })),
    byPiid: vi.fn(async () => ({ rows: [{ award_id: ID }], unknown: false })),
    loadedAt: vi.fn(async () => LOADED),
    ...o,
  };
}

describe('warehouseAwardFallback', () => {
  it('a bare contract number is enough: holder, amount obligated, end date and the load date', async () => {
    const d = deps();
    const r = await warehouseAwardFallback({ piid: '77344421f0104' }, { deps: d, now: NOW });
    expect(d.byPiid).toHaveBeenCalledWith('77344421F0104');
    expect(d.byId).toHaveBeenCalledWith(ID);
    expect(r.state).toBe('found');
    if (r.state !== 'found') return;
    expect(r.award.recipientName).toBe('ACME FEDERAL LLC');
    expect(r.award.obligated).toBe(1250000.5);
    expect(r.award.popEnd).toBe('2027-09-29');
    expect(r.loaded_at).toBe(LOADED);
    expect(r.label).toContain('loaded Dec 21, 2026');
    expect(r.label).toContain('weekly');
    expect(r.one_award_per_number).toBe(true);
    expect(r.note).toMatch(/one award per contract number/);
  });

  it('a full award id skips the number lookup and makes no one-per-number claim', async () => {
    const d = deps();
    const r = await warehouseAwardFallback({ id: ID, piid: '77344421F0104' }, { deps: d, now: NOW });
    expect(d.byPiid).not.toHaveBeenCalled();
    expect(r.state === 'found' && r.one_award_per_number).toBe(false);
    expect(r.state === 'found' && r.note).toBeNull();
  });

  it('fields the copy does not have are missing, never 0', async () => {
    const d = deps({ byId: vi.fn(async () => ({ rows: [{ ...ROW, obligation_amount: null, pop_end_date: null, recipient_name: '' }], unknown: false })) });
    const r = await warehouseAwardFallback({ piid: '77344421F0104' }, { deps: d, now: NOW });
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.award.obligated).toBeNull();
    expect(r.award.popEnd).toBeNull();
    expect(r.award.recipientName).toBeNull();
    expect(r.not_in_copy).toEqual(['ceiling', 'parent_vehicle', 'potential_end_date']);
    expect(r.award).not.toHaveProperty('ceiling');
  });

  it('a genuine $0 obligation stays $0 (only missing is null)', async () => {
    const d = deps({ byId: vi.fn(async () => ({ rows: [{ ...ROW, obligation_amount: 0 }], unknown: false })) });
    const r = await warehouseAwardFallback({ piid: '77344421F0104' }, { deps: d, now: NOW });
    expect(r.state === 'found' && r.award.obligated).toBe(0);
  });

  it('a number the copy does not hold is not_in_warehouse (the caller still says USAspending did not answer)', async () => {
    const d = deps({ byPiid: vi.fn(async () => ({ rows: [], unknown: false })) });
    expect(await warehouseAwardFallback({ piid: 'N0001926C0001' }, { deps: d, now: NOW })).toEqual({ state: 'not_in_warehouse', loaded_at: LOADED });
  });

  it('a failed or blocked warehouse read is unavailable, never not_in_warehouse', async () => {
    const a = await warehouseAwardFallback({ piid: 'N0001926C0001' }, { deps: deps({ byPiid: vi.fn(async () => ({ rows: [], unknown: true })) }), now: NOW });
    expect(a.state).toBe('unavailable');
    const b = await warehouseAwardFallback({ id: ID }, { deps: deps({ byId: vi.fn(async () => ({ rows: [], unknown: true })) }), now: NOW });
    expect(b.state).toBe('unavailable');
    const c = await warehouseAwardFallback({ id: ID }, { deps: deps({ byId: vi.fn(async () => { throw new Error('quota'); }) }), now: NOW });
    expect(c).toEqual({ state: 'unavailable', reason: 'quota' });
  });

  it('a slow warehouse read times out as unavailable', async () => {
    const d = deps({ byPiid: vi.fn(() => new Promise<never>(() => {})) });
    const r = await warehouseAwardFallback({ piid: 'N0001926C0001' }, { deps: d, now: NOW, timeoutMs: 20 });
    expect(r).toEqual({ state: 'unavailable', reason: 'warehouse read timed out' });
  });

  it('garbage input never reaches BigQuery', async () => {
    const d = deps();
    await warehouseAwardFallback({ piid: 'x/../y' }, { deps: d, now: NOW });
    expect(d.byPiid).not.toHaveBeenCalled();
    expect(d.byId).not.toHaveBeenCalled();
  });
});

describe('warehouseLabel', () => {
  it('names the load date, and says when the copy is older than a weekly load', () => {
    expect(warehouseLabel(LOADED, NOW)).toBe('USAspending didn’t answer. From Mindy’s weekly copy of USAspending, loaded Dec 21, 2026.');
    expect(warehouseLabel('2026-11-13T00:00:00Z', NOW)).toMatch(/loaded Nov 13, 2026 \(41 days ago, older than the weekly load should be\)/);
    expect(warehouseLabel(null, NOW)).toMatch(/load date unknown/);
  });
});
