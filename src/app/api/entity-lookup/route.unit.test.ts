/** /api/entity-lookup can spend the shared SAM.gov key, so nobody without the admin password may reach the lookups. */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sam = vi.hoisted(() => ({
  searchEntities: vi.fn(async () => ({ totalCount: 0, entities: [], fromCache: false })),
  getEntityByUEI: vi.fn(), verifySAMStatus: vi.fn(async () => ({})), getCertifications: vi.fn(), findTeamingPartners: vi.fn(async () => []),
}));
const resolveUei = vi.hoisted(() => vi.fn(async () => ({ resolution: 'not_found', entity: null })));
const limit = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/sam/entity-api', () => sam);
vi.mock('@/lib/sam/resolve-uei', () => ({ resolveUei, ueiMessage: () => 'm' }));
vi.mock('@/lib/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/rate-limit')>()),
  checkAdminRateLimit: async () => ({ allowed: limit.allowed, remaining: 0, limit: 30, resetAt: 0 }),
}));

import { GET } from './route';

const MODES = ['uei=TESTUEI00001', 'name=Test', 'cage=1TST1', 'naics=541512', 'mode=verify&uei=TESTUEI00001', 'mode=teaming&naics=541512', ''];
const call = (qs: string, headers: Record<string, string> = {}) => GET(new NextRequest(`https://x.test/api/entity-lookup?${qs}`, { headers }));
const lookups = () => [...Object.values(sam), resolveUei].reduce((n, f) => n + f.mock.calls.length, 0);

beforeEach(() => { vi.clearAllMocks(); limit.allowed = true; vi.stubEnv('ADMIN_PASSWORD', 'right'); });
afterEach(() => vi.unstubAllEnvs());

describe('/api/entity-lookup is admin only', () => {
  it.each(MODES)('no or wrong password is refused before any lookup: "%s"', async (qs) => {
    expect((await call(qs)).status).toBe(401);
    expect((await call(qs, { 'x-admin-password': 'wrong' })).status).toBe(401);
    expect((await call(`${qs}&password=wrong`)).status).toBe(401);
    expect(lookups()).toBe(0);
  });
  it('an unset ADMIN_PASSWORD lets nobody in', async () => {
    vi.stubEnv('ADMIN_PASSWORD', '');
    expect((await call('name=Test', { 'x-admin-password': '' })).status).toBe(401);
    expect(lookups()).toBe(0);
  });
  it('the right password works, by header or query', async () => {
    expect((await call('name=Test', { 'x-admin-password': 'right' })).status).toBe(200);
    expect((await call('cage=1TST1&password=right')).status).toBe(200);
    expect(sam.searchEntities).toHaveBeenCalledTimes(2);
  });
  it('over the limit is 429, even with the right password', async () => {
    limit.allowed = false;
    expect((await call('name=Test', { 'x-admin-password': 'right' })).status).toBe(429);
    expect(lookups()).toBe(0);
  });
});
