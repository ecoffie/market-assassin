/**
 * lookup_sam_entity reads Mindy's copy of SAM.gov only. A row is a normal answer dated by synced_at; a missing row is
 * "not in the copy as of <date>" with its UEI saved; an unreadable table is degraded. "Not registered" is never claimed.
 * (Was CHAIN-1: a live empty result is not absence. The same names still have to resolve, now from the one source.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const h = vi.hoisted(() => ({ byName: vi.fn(), byUei: vi.fn(), saved: vi.fn(), copyDate: vi.fn(async (): Promise<string | null> => '2026-11-30T04:00:00Z') }));
vi.mock('@/lib/sam/entity-local-fallback', async (orig) => ({
  ...(await orig<object>()), lookupLocalEntitiesByName: h.byName, lookupLocalEntityByUEI: h.byUei, samCopyDate: h.copyDate,
}));
vi.mock('@/lib/coverage/log-gap', () => ({ saveMissedKey: h.saved }));
vi.mock('@/lib/sam/registered-poc', async (orig) => ({ ...(await orig<object>()), lookupCachedEntityPocs: async () => ({ status: 'absent' }) }));

const { lookupSamEntity } = await import('./sam-entity');

const FLUIDYNE = { ueiSAM: 'RG3VUTDYFNF8', legalBusinessName: 'FLUIDYNE CORPORATION', registrationStatus: 'Active', physicalAddress: { stateOrProvince: 'NJ' } };
const co = (ueiSAM: string, legalBusinessName: string, dbaName?: string) => ({ ueiSAM, legalBusinessName, dbaName, registrationStatus: 'Active' });
const names = (...es: unknown[]) => h.byName.mockResolvedValue({ status: 'found', hits: es.map((entity, i) => ({ entity, asOf: `2026-11-0${i + 1}` })) });

beforeEach(() => { h.byName.mockReset(); h.byUei.mockReset(); h.saved.mockReset(); });

describe('a row in the copy is a normal answer', () => {
  it('by UEI: grounded, not degraded, dated by the row', async () => {
    h.byUei.mockResolvedValue({ status: 'found', hit: { entity: FLUIDYNE, asOf: '2026-11-20' } });
    const r = await lookupSamEntity({ uei: 'rg3vutdyfnf8' });
    expect(h.byUei).toHaveBeenCalledWith('RG3VUTDYFNF8');
    expect(r._meta).toMatchObject({ grounded: true, degraded: false, source: 'local_registry', as_of: '2026-11-20', registration_as_of: '2026-11-20', lookup_status: 'found', match_count: 1 });
  });

  it('by name: the picked company is dated by ITS row, not the first hit\'s', async () => {
    names(co('OTHERUEI0001', 'FLUIDYNE SERVICES LLC'), FLUIDYNE);
    const r = await lookupSamEntity({ name: 'Fluidyne', state: 'nj' });
    expect(h.byName).toHaveBeenCalledWith('Fluidyne', 10, 'NJ');
    expect(r.entity?.ueiSAM).toBe('RG3VUTDYFNF8');
    expect(r._meta).toMatchObject({ lookup_status: 'found', match_count: 2, as_of: '2026-11-02' });
  });

  it('a DBA name picks the company that trades under it', async () => {
    names(co('OTHER1XXXXXX', 'MONARCH INC'), co('MMWUEI000001', 'MONARCH MARINE WORKS INC', 'Monarch Yachts'), co('OTHER2XXXXXX', 'MONARCH CONSULTING LLC'));
    const r = await lookupSamEntity({ name: 'Monarch Yachts' });
    expect(r._meta.lookup_status).toBe('found');
    expect(r.entity?.legalBusinessName).toBe('MONARCH MARINE WORKS INC');
  });

  it('an ambiguous family never selects the first match', async () => {
    names(co('AAAA00000001', 'FLUIDYNE SUPPORT SERVICES LLC'), co('BBBB00000002', 'FLUIDYNE MANAGEMENT SERVICES LLC'));
    const r = await lookupSamEntity({ name: 'Fluidyne' });
    expect(r.entity).toBeNull();
    expect(r.matches).toHaveLength(2);
    expect(r._meta.lookup_status).toBe('ambiguous');
  });
});

describe('a missing row is dated and saved, never "not registered"', () => {
  it('by UEI', async () => {
    h.byUei.mockResolvedValue({ status: 'absent' });
    const r = await lookupSamEntity({ uei: 'RG3VUTDYFNF8' });
    expect(r._meta).toMatchObject({ grounded: false, degraded: false, lookup_status: 'not_found', as_of: '2026-11-30T04:00:00Z' });
    expect(r._meta.source_note).toMatch(/^Not in the copy of SAM\.gov as of 2026-11-30\. That is not evidence the business is unregistered/);
    expect(h.saved).toHaveBeenCalledWith('entity', 'RG3VUTDYFNF8', 'mcp');
  });

  it('by name: says what was searched; a company name is not a key, so nothing is saved', async () => {
    h.byName.mockResolvedValue({ status: 'absent' });
    const r = await lookupSamEntity({ name: 'ZZQX NO SUCH COMPANY ZZZ' });
    expect(r._meta).toMatchObject({ grounded: false, degraded: false, lookup_status: 'not_found' });
    expect(r._meta.reconciliation).toMatchObject({ outcome: 'not_found', sources_checked: [{ source: 'local_registry', hits: 0, status: 'ok' }] });
    expect(r._meta.reconciliation?.note).toMatch(/Legal and DBA names were both searched/);
    expect(h.saved).not.toHaveBeenCalled();
  });
});

describe('an unreadable table is unavailable', () => {
  it.each([
    ['reported', () => h.byUei.mockResolvedValue({ status: 'unavailable', detail: 'down' })],
    ['thrown', () => h.byUei.mockRejectedValue(new Error('down'))],
  ])('%s → lookup_failed and degraded (never charged); no date, nothing saved', async (_l, arrange) => {
    arrange();
    const r = await lookupSamEntity({ uei: 'RG3VUTDYFNF8' });
    expect(r._meta).toMatchObject({ grounded: false, degraded: true, lookup_status: 'lookup_failed' });
    expect(r._meta).not.toHaveProperty('as_of');
    expect(r._meta.source_note).toMatch(/could not be read just now\. That is not evidence the business is unregistered/);
    expect(h.saved).not.toHaveBeenCalled();
  });

  it('an empty query asks nobody', async () => {
    expect((await lookupSamEntity({}))._meta).toMatchObject({ grounded: false, degraded: false, lookup_status: 'empty' });
    expect(h.byName).not.toHaveBeenCalled();
    expect(h.byUei).not.toHaveBeenCalled();
  });
});
