/**
 * resolveRecompeteDetail must tell a CONFIRMED miss from an upstream failure (unknown is never zero):
 * - a confirmed miss (PIID lookup not_found, or detail HTTP 404) is stamped empty, so the row is not
 *   re-claimed at the top of every value-ordered batch and the cron does not stay `partial` forever;
 * - an upstream failure (PIID lookup unavailable, detail non-2xx / dropped) throws DetailFetchError, so
 *   the row stays NULL and retries; it is never stamped as an empty, finished row.
 * The USASpending module is mocked, including the back-compat null readers, so this also runs on the
 * pre-fix code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Lookup<T> = { state: 'found'; value: T } | { state: 'not_found' } | { state: 'unavailable'; reason: string };
const h = vi.hoisted(() => ({
  piid: [] as Lookup<string>[],
  detail: [] as Lookup<{ pscCode: string; pscDescription: string; description: string }>[],
  detailCalls: 0,
  piidCalls: 0,
}));

vi.mock('@/lib/usaspending/award-detail', () => {
  const resolvePiidToIdChecked = async () => { h.piidCalls++; return h.piid.shift() ?? { state: 'not_found' }; };
  const fetchAwardDetailChecked = async () => { h.detailCalls++; return h.detail.shift() ?? { state: 'unavailable', reason: 'test' }; };
  return {
    resolvePiidToIdChecked,
    fetchAwardDetailChecked,
    resolvePiidToId: async () => { const r = await resolvePiidToIdChecked(); return r.state === 'found' ? r.value : null; },
    fetchAwardDetail: async () => { const r = await fetchAwardDetailChecked(); return r.state === 'found' ? r.value : null; },
  };
});

import { resolveRecompeteDetail, DetailFetchError } from './detail-enrich';

const FOUND = { state: 'found' as const, value: { pscCode: 'R499', pscDescription: 'Other professional\u0000 services', description: 'Support' } };
const DOWN = { state: 'unavailable' as const, reason: 'detail HTTP 503' };
const fast = { maxRetries: 3, pauseMs: () => 0 };

beforeEach(() => { h.piid = []; h.detail = []; h.detailCalls = 0; h.piidCalls = 0; });

describe('resolveRecompeteDetail: confirmed miss vs upstream failure', () => {
  it('a detail HTTP 404 on a generated id is a confirmed miss: empty after one call, not retried or thrown', async () => {
    h.detail = [{ state: 'not_found' }];
    await expect(resolveRecompeteDetail('CONT_AWD_X_9700_-NONE-_-NONE-', fast))
      .resolves.toEqual({ psc_code: null, psc_description: null, description: null });
    expect(h.detailCalls).toBe(1);
  });

  it('a PIID lookup that FAILED upstream throws (row stays NULL), never stamped empty', async () => {
    h.piid = [{ state: 'unavailable', reason: 'search HTTP 503' }];
    await expect(resolveRecompeteDetail('FA824018C7218', fast)).rejects.toBeInstanceOf(DetailFetchError);
    expect(h.detailCalls).toBe(0);
  });

  it('a PIID with no match in any award group is a confirmed miss: empty, no detail call', async () => {
    h.piid = [{ state: 'not_found' }];
    await expect(resolveRecompeteDetail('FA824018C7218', fast))
      .resolves.toEqual({ psc_code: null, psc_description: null, description: null });
    expect(h.detailCalls).toBe(0);
  });

  it('a NARROWED not_found (awards exist, incumbent UEI/name did not line up) is not a miss: throws, never stamped empty (Reviewer B on #3471)', async () => {
    h.piid = [{ state: 'not_found', matched: 2 } as unknown as Lookup<string>];
    await expect(resolveRecompeteDetail('75N99026F00004', fast)).rejects.toBeInstanceOf(DetailFetchError);
    expect(h.detailCalls).toBe(0);
  });

  it('a not_found with matched: 0 is still a confirmed miss: empty', async () => {
    h.piid = [{ state: 'not_found', matched: 0 } as unknown as Lookup<string>];
    await expect(resolveRecompeteDetail('FA824018C7218', fast))
      .resolves.toEqual({ psc_code: null, psc_description: null, description: null });
  });

  it('a resolved PIID fetches the detail and strips NUL', async () => {
    h.piid = [{ state: 'found', value: 'CONT_AWD_FA824018C7218_9700_-NONE-_-NONE-' }];
    h.detail = [FOUND];
    await expect(resolveRecompeteDetail('FA824018C7218', fast))
      .resolves.toEqual({ psc_code: 'R499', psc_description: 'Other professional services', description: 'Support' });
  });

  it('an unavailable detail is retried, then succeeds', async () => {
    h.detail = [DOWN, DOWN, FOUND];
    await expect(resolveRecompeteDetail('CONT_AWD_Y', fast)).resolves.toMatchObject({ psc_code: 'R499' });
    expect(h.detailCalls).toBe(3);
  });

  it('a detail that stays unavailable throws after maxRetries + 1 calls', async () => {
    h.detail = [DOWN, DOWN, DOWN, DOWN];
    await expect(resolveRecompeteDetail('CONT_AWD_Z', fast)).rejects.toBeInstanceOf(DetailFetchError);
    expect(h.detailCalls).toBe(4);
  });
});
