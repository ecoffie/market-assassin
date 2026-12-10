import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ leases: new Map<string, string>(), inserted: [] as Array<Record<string, unknown>> }));
vi.mock('@vercel/kv', () => ({
  kv: {
    set: async (key: string, owner: string) => {
      if (state.leases.has(key)) return null;
      state.leases.set(key, owner);
      return 'OK';
    },
    eval: async (_lua: string, [key]: string[], [owner]: string[]) =>
      Number(state.leases.get(key) === owner && state.leases.delete(key)),
    get: async () => null,
    incr: async () => 1,
  },
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        state.inserted.push(row);
        return { select: () => ({ maybeSingle: async () => ({ data: { id: 'pp-1', ...row }, error: null }) }) };
      },
      select: () => ({ eq: () => ({ is: () => ({ limit: async () => ({ data: [], error: null }) }) }) }),
    }),
  }),
}));
vi.mock('@/lib/vault/embed-evidence', () => ({ embedVaultRow: vi.fn(async () => true) }));
vi.mock('@/lib/alerts/capability-vector', () => ({ invalidateCapabilityVector: vi.fn(async () => {}) }));

import { savePastPerformance } from './company-profile';
import { acquireVaultWriteLease } from '@/lib/vault/write-fence';

const REAL = { title: 'Grounds maintenance, Dayton parks', customer: 'City of Dayton', scope: 'Mowed and maintained 40 acres weekly.', confirm_real: true };

beforeEach(() => {
  state.leases.clear();
  state.inserted.length = 0;
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('MCP save_past_performance honors the Vault deletion fence', () => {
  it('saves and releases the fence when no deletion is running', async () => {
    const r = await savePastPerformance({ ...REAL, userEmail: 'owner@x.com' });
    expect(r.saved).toBe(true);
    expect(state.leases.size).toBe(0);
  });

  it('creates no row while a complete Vault deletion holds the owner fence', async () => {
    const held = await acquireVaultWriteLease('owner@x.com');
    expect(held.ok).toBe(true);
    const r = await savePastPerformance({ ...REAL, userEmail: 'owner@x.com' });
    expect(r).toMatchObject({ saved: false });
    expect(state.inserted).toHaveLength(0);
  });
});
