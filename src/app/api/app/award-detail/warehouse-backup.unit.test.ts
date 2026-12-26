/**
 * Warehouse backup (2019-12-24): when live USAspending does not answer, the 503 carries the award from Mindy's weekly
 * copy, looked up by the bare contract number (or the award id when live resolved it). A live 404 is never replaced.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  resolve: vi.fn(),
  detail: vi.fn(),
  warehouse: vi.fn(),
}));

vi.mock('@/lib/usaspending/award-detail', () => ({
  fetchAwardDetailChecked: m.detail,
  resolvePiidToIdChecked: m.resolve,
}));
vi.mock('@/lib/usaspending/warehouse-award', async (orig) => ({ ...(await orig<typeof import('@/lib/usaspending/warehouse-award')>()), warehouseAwardFallback: m.warehouse }));
vi.mock('@/lib/usaspending/award-detail-context', () => ({
  buildRecordChecksBlock: vi.fn(() => null),
  fetchParentAwardContext: vi.fn(async () => null),
}));
vi.mock('@/lib/dod-contracts/timed-check', () => ({
  timedAnnouncementForAward: vi.fn(async () => ({ check: 'not_applicable' })),
  timedResolveAnnounced: vi.fn(async () => ({ check: 'none_found', related: [], result_state: null })),
}));
vi.mock('@/lib/dod-contracts/lookup', () => ({ ANNOUNCED_NOT_PUBLISHED_LABEL: 'x', ANNOUNCED_SOURCE_TAG: 't', defaultDodAwardsSource: vi.fn() }));

import { GET } from './route';

const FOUND = { state: 'found', award: { awardId: 'CONT_AWD_X', recipientName: 'ACME FEDERAL LLC', obligated: 5, popEnd: '2027-09-29' }, loaded_at: '2019-12-21T06:00:00Z', label: 'l', note: null, one_award_per_number: true, not_in_copy: [] };
const get = (q: string) => GET(new NextRequest(`https://x.test/api/app/award-detail?${q}`));

describe('award-detail route: warehouse backup', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}); m.warehouse.mockResolvedValue(FOUND); });

  it('contract-number search unavailable: 503 (never not found) with the warehouse award by the bare number', async () => {
    m.resolve.mockResolvedValue({ state: 'unavailable', reason: 'timeout' });
    const res = await get('piid=77344421F0104&announced=1');
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, unavailable: true, warehouse: { state: 'found' } });
    expect(JSON.stringify(body)).not.toMatch(/not found/i);
    expect(m.warehouse).toHaveBeenCalledWith({ piid: '77344421F0104' });
  });

  it('detail fetch unavailable after live resolved the number: the warehouse is read by that award id', async () => {
    m.resolve.mockResolvedValue({ state: 'found', value: 'CONT_AWD_X', matched: 1 });
    m.detail.mockResolvedValue({ state: 'unavailable', reason: '502' });
    const res = await get('piid=77344421F0104');
    expect(res.status).toBe(503);
    expect(m.warehouse).toHaveBeenCalledWith({ id: 'CONT_AWD_X' });
    expect((await res.json()).warehouse.state).toBe('found');
  });

  it('a warehouse miss or failure still answers 503 unavailable, never 404', async () => {
    m.resolve.mockResolvedValue({ state: 'unavailable', reason: 'timeout' });
    m.warehouse.mockResolvedValue({ state: 'not_in_warehouse', loaded_at: null });
    const res = await get('piid=N0001926C0001');
    expect(res.status).toBe(503);
    expect((await res.json()).warehouse.state).toBe('not_in_warehouse');
  });

  it('a live 404 is not replaced by the warehouse', async () => {
    m.resolve.mockResolvedValue({ state: 'found', value: 'CONT_AWD_X', matched: 1 });
    m.detail.mockResolvedValue({ state: 'not_found' });
    const res = await get('id=CONT_AWD_X');
    expect(res.status).toBe(404);
    expect(m.warehouse).not.toHaveBeenCalled();
    m.resolve.mockResolvedValue({ state: 'not_found', matched: 0 });
    const miss = await get('piid=NOPE123');
    expect(miss.status).toBe(404);
    expect(m.warehouse).not.toHaveBeenCalled();
  });
});

describe('award-detail route: preview-only ?usaspending=skip (Eric 2026-12-24)', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); vi.spyOn(console, 'error').mockImplementation(() => {}); m.warehouse.mockResolvedValue(FOUND); });

  it('on a Preview it skips the live call, reads the warehouse by the bare number, and says skipped, not failed', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    const res = await get('piid=77344421F0104&announced=1&usaspending=skip');
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(m.resolve).not.toHaveBeenCalled();
    expect(m.detail).not.toHaveBeenCalled();
    expect(m.warehouse).toHaveBeenCalledWith({ piid: '77344421F0104' });
    expect(body).toMatchObject({ skipped_on_preview: true, warehouse: { state: 'found' } });
    expect(body.warehouse.label).toBe('Preview test: the live USAspending call was skipped on this preview. From Mindy’s weekly copy of USAspending, loaded Dec 21, 2019.');
    expect(JSON.stringify(body)).not.toMatch(/not found|didn’t answer|could not be reached/i);
  });

  it('Production ignores the switch: the live call runs and a live 404 still says not found', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    m.resolve.mockResolvedValue({ state: 'found', value: 'CONT_AWD_X', matched: 1 });
    m.detail.mockResolvedValue({ state: 'not_found' });
    const res = await get('id=CONT_AWD_X&usaspending=skip');
    expect(m.detail).toHaveBeenCalledWith('CONT_AWD_X');
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found/i);
    expect(m.warehouse).not.toHaveBeenCalled();
  });

  it('on a Preview without the switch, a live 404 still says not found', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    m.resolve.mockResolvedValue({ state: 'not_found', matched: 0 });
    const res = await get('piid=NOPE123');
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/Could not resolve/);
    expect(m.warehouse).not.toHaveBeenCalled();
  });

  it('local dev (no VERCEL_ENV) ignores the switch', async () => {
    vi.stubEnv('VERCEL_ENV', '');
    m.resolve.mockResolvedValue({ state: 'unavailable', reason: 'timeout' });
    const res = await get('piid=77344421F0104&usaspending=skip');
    expect(m.resolve).toHaveBeenCalled();
    expect((await res.json()).skipped_on_preview).toBeUndefined();
  });
});
