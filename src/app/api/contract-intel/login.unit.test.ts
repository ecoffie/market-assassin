/** These routes spend the shared SAM.gov key: without the admin password, nothing may be looked up. */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sam = vi.hoisted(() => ({
  getContractsByIncumbent: vi.fn(async () => []), searchContractAwards: vi.fn(async () => ({ contracts: [] })),
  getExpiringContracts: vi.fn(async () => []), getLowCompetitionContracts: vi.fn(async () => []), getContractFamily: vi.fn(async () => null),
}));
const limit = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/lib/sam', () => sam);
vi.mock('@/lib/rate-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/rate-limit')>()),
  checkAdminRateLimit: async () => ({ allowed: limit.allowed, remaining: 0, limit: 30, resetAt: 0 }),
}));

import { GET as competitor } from './competitor/route';
import { GET as expiring } from './expiring/route';
import { GET as research } from './research/route';

// [name, route, query, status once let in (research: the faked lookup finds no contract)]
const CASES = [
  ['competitor by UEI', competitor, 'uei=TESTUEI00001', 200],
  ['competitor by name', competitor, 'company=Test', 200],
  ['expiring', expiring, 'naics=541512', 200],
  ['expiring, low competition', expiring, 'naics=541512&competition=low', 200],
  ['research', research, 'piid=TEST-0001', 404],
] as const;
const req = (qs: string, headers: Record<string, string> = {}) => new NextRequest(`https://x.test/api/contract-intel/r?${qs}`, { headers });
const lookups = () => Object.values(sam).reduce((n, f) => n + f.mock.calls.length, 0);

beforeEach(() => { vi.clearAllMocks(); limit.allowed = true; vi.stubEnv('ADMIN_PASSWORD', 'right'); });
afterEach(() => vi.unstubAllEnvs());

describe.each(CASES)('contract-intel %s', (_name, GET, qs, okStatus) => {
  it('refuses no password and a wrong one before any lookup', async () => {
    for (const r of [req(qs), req(qs, { 'x-admin-password': 'wrong' }), req(`${qs}&password=wrong`)]) expect((await GET(r)).status).toBe(401);
    vi.stubEnv('ADMIN_PASSWORD', '');
    expect((await GET(req(qs, { 'x-admin-password': '' }))).status).toBe(401);
    expect(lookups()).toBe(0);
  });
  it('is 429 over the limit, before any lookup', async () => {
    limit.allowed = false;
    expect((await GET(req(qs, { 'x-admin-password': 'right' }))).status).toBe(429);
    expect(lookups()).toBe(0);
  });
  it('works with the password, by header or query', async () => {
    expect((await GET(req(qs, { 'x-admin-password': 'right' }))).status).toBe(okStatus);
    expect((await GET(req(`${qs}&password=right`))).status).toBe(okStatus);
    expect(lookups()).toBe(2);
  });
});
