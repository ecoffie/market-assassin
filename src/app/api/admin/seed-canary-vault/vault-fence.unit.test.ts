import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => {
  process.env.ADMIN_PASSWORD = 'pw';
  return { writes: 0 };
});
vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
import { fakeKv } from '@/lib/vault/fake-kv.testing';
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {
        upsert: () => { state.writes += 1; return Promise.resolve({ error: null }); },
        insert: () => { state.writes += 1; return Promise.resolve({ error: null }); },
        delete: () => q,
        update: () => q,
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (res: (v: unknown) => unknown) => res({ error: null, count: 0 }),
      };
      return q;
    },
  }),
}));

import { POST } from './route';
import { acquireVaultWriteLease } from '@/lib/vault/write-fence';

const seed = () => new NextRequest('http://localhost/api/admin/seed-canary-vault?password=pw&mode=execute&email=canary@x.com', { method: 'POST' });

beforeEach(() => {
  fakeKv.leases.clear();
  state.writes = 0;
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/admin/seed-canary-vault honors the Vault deletion fence', () => {
  it('seeds and releases the fence when no deletion is running', async () => {
    const res = await POST(seed());
    expect(res.status).toBe(200);
    expect(state.writes).toBeGreaterThan(0);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('writes nothing while a complete Vault deletion holds the owner fence', async () => {
    expect((await acquireVaultWriteLease('canary@x.com')).ok).toBe(true);
    const res = await POST(seed());
    expect(res.status).toBe(409);
    expect(state.writes).toBe(0);
  });
});
