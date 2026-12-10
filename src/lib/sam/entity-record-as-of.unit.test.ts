/**
 * sam-expiry-as-of-date (2026-12-10). An entity answer can be a sam_api_cache hit up to 30 days old (cacheTTLHours
 * 720). searchEntities now passes that copy's fetched_at through as `recordAsOf`, so lookup_sam_entity and Ask Mindy
 * can date the expiry instead of presenting an old copy as today's. Unknown stays absent, never "now".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const makeSAMRequest = vi.fn();
vi.mock('./utils', () => ({
  getSAMAPIConfig: vi.fn(() => ({ apiType: 'entity', baseUrl: 'https://api.sam.gov/entity-information/v3', apiKey: 'k1', cacheTTLHours: 720 })),
  makeSAMRequest: (...a: unknown[]) => makeSAMRequest(...a),
  getAllDistinctSAMKeys: vi.fn(() => ['k1']),
}));

const { searchEntities, getEntityByUEI } = await import('./entity-api');

const body = { entityData: [{ entityRegistration: { ueiSAM: 'ASOFTEST0001', legalBusinessName: 'AS OF TEST LLC', registrationStatus: 'A', registrationExpirationDate: '2031-12-01' } }], totalRecords: 1 };

beforeEach(() => { makeSAMRequest.mockReset(); });

describe('entity answers carry the date of the copy', () => {
  it('a cache hit carries its fetched_at on the result and on each entity', async () => {
    makeSAMRequest.mockResolvedValue({ data: body, error: null, fromCache: true, fetchedAt: '2031-11-27T09:00:00Z' });
    const r = await searchEntities({ uei: 'ASOFTEST0001', size: 1 });
    expect(r.fetchedAt).toBe('2031-11-27T09:00:00Z');
    expect(r.entities[0].recordAsOf).toBe('2031-11-27T09:00:00Z');
    expect((await getEntityByUEI('ASOFTEST0001'))?.recordAsOf).toBe('2031-11-27T09:00:00Z');
  });

  it('an unknown copy date is left absent, never filled with now', async () => {
    makeSAMRequest.mockResolvedValue({ data: body, error: null, fromCache: true });
    const r = await searchEntities({ uei: 'ASOFTEST0001', size: 1 });
    expect(r.fetchedAt).toBeNull();
    expect(r.entities[0]).not.toHaveProperty('recordAsOf');
  });
});
