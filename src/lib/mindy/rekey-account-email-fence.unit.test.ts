/**
 * reKeyAccountEmail moves the five Vault tables between two owners, so it must hold BOTH owners' Vault
 * write fences (sorted order) for the whole move and refuse, moving nothing, when either owner is
 * being deleted or was deleted since the request began (VAULT_COMPLETE_DELETION on). Flag off: unchanged.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const db = vi.hoisted(() => ({
  updates: [] as Array<{ table: string; col: string }>,
  onUpdate: undefined as (() => Promise<void>) | undefined,
}));

vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { admin: { listUsers: async () => ({ data: { users: [] } }), updateUserById: async () => ({ error: null }) } },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.contains = () => q;
      q.eq = (col: string) => {
        if (q._update) {
          return (async () => {
            db.updates.push({ table, col });
            if (db.onUpdate) await db.onUpdate();
            return { error: null, count: 1 };
          })();
        }
        return q;
      };
      q.update = () => { q._update = true; return q; };
      q.maybeSingle = async () => ({ data: null, error: null });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
      return q;
    },
  }),
}));

import { reKeyAccountEmail } from './rekey-account-email';
import { fakeKv } from '@/lib/vault/fake-kv.testing';
import { acquireVaultWriteLease, captureVaultEpoch } from '@/lib/vault/write-fence';
import { deleteAllVaultData } from '@/lib/vault/vault-data';
import { createHash } from 'node:crypto';

const OLD = 'old@acme.com';
const NEW = 'new@acme.com';
const leaseKey = (email: string) => `vault:write-fence:${createHash('sha256').update(email.toLowerCase()).digest('hex')}`;
const sweepClient = () => ({
  storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
  from: () => ({ delete: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
}) as never;

beforeEach(() => { fakeKv.reset(); db.updates = []; db.onUpdate = undefined; });
afterEach(() => vi.unstubAllEnvs());

describe('reKeyAccountEmail Vault write fences (VAULT_COMPLETE_DELETION on)', () => {
  beforeEach(() => vi.stubEnv('VAULT_COMPLETE_DELETION', 'true'));

  it('holds BOTH owners\' leases while the Vault tables move, and releases both afterwards', async () => {
    const heldDuring: Array<[boolean, boolean]> = [];
    db.onUpdate = async () => { heldDuring.push([fakeKv.leases.has(leaseKey(OLD)), fakeKv.leases.has(leaseKey(NEW))]); };
    const r = await reKeyAccountEmail(OLD, NEW, 'execute');
    expect(r.ok).toBe(true);
    expect(db.updates.some((u) => u.table === 'user_vault_documents' || u.table === 'user_identity_profile')).toBe(true);
    expect(heldDuring.length).toBeGreaterThan(0);
    expect(heldDuring.every(([a, b]) => a && b)).toBe(true);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('acquires the two leases in sorted order', async () => {
    const order: string[] = [];
    const real = fakeKv.kv.set;
    const spy = vi.spyOn(fakeKv.kv, 'set').mockImplementation(async (key: string, value: string) => {
      if (key.startsWith('vault:write-fence:')) order.push(key);
      return real(key, value);
    });
    await reKeyAccountEmail(NEW, OLD, 'execute'); // argument order must not matter
    spy.mockRestore();
    const owners = [OLD, NEW].sort();
    expect(order).toEqual(owners.map(leaseKey));
  });

  for (const [label, busy] of [['old', OLD], ['new', NEW]] as const) {
    it(`refuses with 409 and moves nothing while the ${label} owner's lease is held; the other lease is not leaked`, async () => {
      const held = await acquireVaultWriteLease(busy);
      expect(held.ok).toBe(true);
      const r = await reKeyAccountEmail(OLD, NEW, 'execute');
      expect(r.ok).toBe(false);
      expect(r.fence).toMatchObject({ status: 409 });
      expect(db.updates).toEqual([]);
      expect(fakeKv.leases.size).toBe(1);
      if (held.ok) await held.release();
      expect(fakeKv.leases.size).toBe(0);
    });

    it(`refuses with 409 when the ${label} owner's Vault was deleted after the request captured its epoch`, async () => {
      const epoch = await captureVaultEpoch(OLD, NEW);
      await deleteAllVaultData(sweepClient(), busy);
      const r = await reKeyAccountEmail(OLD, NEW, 'execute', { epoch });
      expect(r.ok).toBe(false);
      expect(r.fence).toMatchObject({ status: 409 });
      expect(db.updates).toEqual([]);
      expect(fakeKv.leases.size).toBe(0);
    });
  }

  it('fails closed with 503 when the fence store is unavailable', async () => {
    fakeKv.failLease = true;
    const r = await reKeyAccountEmail(OLD, NEW, 'execute');
    expect(r.ok).toBe(false);
    expect(r.fence).toMatchObject({ status: 503 });
    expect(db.updates).toEqual([]);
  });

  it('fails closed with 503 when an epoch cannot be read', async () => {
    fakeKv.failEpochRead = true;
    const r = await reKeyAccountEmail(OLD, NEW, 'execute');
    expect(r.fence).toMatchObject({ status: 503 });
    expect(db.updates).toEqual([]);
  });

  it('preview mode takes no lease and no epoch', async () => {
    const r = await reKeyAccountEmail(OLD, NEW, 'preview');
    expect(r.ok).toBe(true);
    expect(fakeKv.leases.size).toBe(0);
    expect(db.updates).toEqual([]);
  });
});

describe('flag off: unchanged', () => {
  it('moves the data with no fence KV traffic', async () => {
    vi.stubEnv('VAULT_COMPLETE_DELETION', '');
    const set = vi.spyOn(fakeKv.kv, 'set');
    const get = vi.spyOn(fakeKv.kv, 'get');
    const r = await reKeyAccountEmail(OLD, NEW, 'execute');
    expect(r.ok).toBe(true);
    expect(r.fence).toBeUndefined();
    expect(set.mock.calls.filter(([k]) => String(k).startsWith('vault:'))).toEqual([]);
    expect(get.mock.calls.filter(([k]) => String(k).startsWith('vault:'))).toEqual([]);
    set.mockRestore(); get.mockRestore();
  });
});
