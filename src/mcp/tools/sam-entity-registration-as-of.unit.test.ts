/**
 * sam-expiry-as-of-date (2026-12-10). A customer renewed SAM two weeks earlier, yet Mindy (app and MCP) still
 * read the old expiry from its stored copy with no date on it. lookup_sam_entity now dates every registration it
 * returns (_meta.registration_as_of) and carries one host rule: say the copy's date and that a recent renewal may
 * not show yet. Unknown stays null, never "today". No live SAM call is added.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { byUeiLive, byUeiLocal } = vi.hoisted(() => ({ byUeiLive: vi.fn(), byUeiLocal: vi.fn() }));
vi.mock('@/lib/sam/entity-api', async (orig) => ({
  ...(await orig<object>()),
  getEntityByUEI: (...a: unknown[]) => byUeiLive(...a),
  searchEntities: async () => { throw new Error('not used'); },
}));
vi.mock('@/lib/sam/entity-local-fallback', async (orig) => ({
  ...(await orig<object>()),
  lookupLocalEntityByUEI: (...a: unknown[]) => byUeiLocal(...a),
}));
vi.mock('@/lib/sam/registered-poc', async (orig) => ({ ...(await orig<object>()), lookupCachedEntityPocs: async () => ({ status: 'absent' }) }));

import { lookupSamEntity, SAM_EXPIRY_AS_OF_RULE } from './sam-entity';

const ENT = {
  ueiSAM: 'ASOFTEST0001', cageCode: '', legalBusinessName: 'AS OF TEST LLC', registrationStatus: 'Active',
  registrationExpirationDate: '2031-12-01', daysUntilExpiration: 40, isActive: true, physicalAddress: {}, naicsList: [],
};

beforeEach(() => { byUeiLive.mockReset(); byUeiLocal.mockReset(); });

describe('lookup_sam_entity dates the registration copy', () => {
  it('a SAM response served from Mindy\'s cache carries that copy\'s date, plus the host rule', async () => {
    byUeiLive.mockResolvedValue({ ...ENT, recordAsOf: '2031-11-27T09:00:00Z' });
    const r = await lookupSamEntity({ uei: 'ASOFTEST0001' });
    expect(r._meta.registration_as_of).toBe('2031-11-27T09:00:00Z');
    expect(r.host_rules).toEqual([SAM_EXPIRY_AS_OF_RULE]);
    expect(SAM_EXPIRY_AS_OF_RULE).toMatch(/registration_as_of/);
    expect(SAM_EXPIRY_AS_OF_RULE).toMatch(/recent renewal may not show yet/);
    expect(SAM_EXPIRY_AS_OF_RULE).toMatch(/date of Mindy's copy unknown/);
  });

  it('a mirror row (research mode) is dated by its synced_at', async () => {
    byUeiLocal.mockResolvedValue({ status: 'found', hit: { entity: ENT, asOf: '2031-11-20T00:00:00Z' } });
    const r = await lookupSamEntity({ uei: 'ASOFTEST0001' }, { cacheOnly: true });
    expect(r._meta.registration_as_of).toBe('2031-11-20T00:00:00Z');
    expect(r.host_rules).toEqual([SAM_EXPIRY_AS_OF_RULE]);
  });

  it('an unknown copy date stays null, never invented', async () => {
    byUeiLive.mockResolvedValue({ ...ENT });
    const r = await lookupSamEntity({ uei: 'ASOFTEST0001' });
    expect(r._meta).toHaveProperty('registration_as_of', null);
  });

  it('no entity → no as-of field and no host rule', async () => {
    byUeiLive.mockResolvedValue(null);
    byUeiLocal.mockResolvedValue({ status: 'absent' });
    const r = await lookupSamEntity({ uei: 'ASOFTEST0001' });
    expect(r.entity).toBeNull();
    expect(r._meta).not.toHaveProperty('registration_as_of');
    expect(r.host_rules).toBeUndefined();
  });
});
