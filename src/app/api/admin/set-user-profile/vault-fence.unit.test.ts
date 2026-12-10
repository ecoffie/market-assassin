import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const kvState = vi.hoisted(() => {
  process.env.ADMIN_PASSWORD = 'pw';
  return { leases: new Map<string, string>(), epochs: new Map<string, number>() };
});
vi.mock('@vercel/kv', () => ({
  kv: {
    set: async (key: string, owner: string) => {
      if (kvState.leases.has(key)) return null;
      kvState.leases.set(key, owner);
      return 'OK';
    },
    eval: async (_lua: string, [key]: string[], [owner]: string[]) =>
      Number(kvState.leases.get(key) === owner && kvState.leases.delete(key)),
    get: async (key: string) => kvState.epochs.get(key) ?? null,
    incr: async (key: string) => {
      const next = (kvState.epochs.get(key) ?? 0) + 1;
      kvState.epochs.set(key, next);
      return next;
    },
  },
}));

const db = vi.hoisted(() => ({ identityWrites: [] as Record<string, unknown>[], settingsWrites: 0, onSettingsRead: undefined as (() => Promise<void>) | undefined }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      if (table === 'user_identity_profile') {
        return { upsert: async (row: Record<string, unknown>) => { db.identityWrites.push(row); return { error: null }; } };
      }
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => {
          if (db.onSettingsRead) await db.onSettingsRead();
          return { data: { user_email: 'owner@x.com' }, error: null };
        },
        update: () => { db.settingsWrites += 1; return q; },
        insert: () => { db.settingsWrites += 1; return q; },
        then: (res: (v: unknown) => unknown) => res({ error: null }),
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/vault/legal-name', () => ({ resolveLegalNamePatch: async () => ({ patch: {} }) }));

import { POST } from './route';
import { deleteAllVaultData } from '@/lib/vault/vault-data';
import type { SupabaseClient } from '@supabase/supabase-js';

const OWNER = 'owner@x.com';
const restore = () => new NextRequest('http://localhost/api/admin/set-user-profile?password=pw', {
  method: 'POST',
  body: JSON.stringify({ email: OWNER, vault: { uei: 'ABCDEFGHJKL1' } }),
});

function sweepClient(onFirstDelete?: () => Promise<void>): SupabaseClient {
  let fired = false;
  const storage = { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }), upload: async () => ({ error: null }) }) };
  return {
    storage,
    from: () => ({ delete: () => ({ eq: async () => {
      if (!fired && onFirstDelete) { fired = true; await onFirstDelete(); }
      return { count: 0, error: null };
    } }) }),
  } as unknown as SupabaseClient;
}

beforeEach(() => {
  kvState.leases.clear();
  kvState.epochs.clear();
  db.identityWrites.length = 0;
  db.settingsWrites = 0;
  db.onSettingsRead = undefined;
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/admin/set-user-profile: Vault identity restore is fenced', () => {
  it('writes the identity row when no deletion is running', async () => {
    const res = await POST(restore());
    expect(res.status).toBe(200);
    expect(db.identityWrites).toHaveLength(1);
    expect(kvState.leases.size).toBe(0);
  });

  it('refuses with 409 and writes nothing while an account deletion holds the fence', async () => {
    let during: Response | undefined;
    await deleteAllVaultData(sweepClient(async () => { during = await POST(restore()); }), OWNER);
    expect(during!.status).toBe(409);
    expect(db.identityWrites).toHaveLength(0);
    expect(db.settingsWrites).toBe(0);
  });

  it('refuses a restore that began before the deletion finished, even though the fence is free again', async () => {
    // The restore has been authorized and is validating its NAICS codes (a settings read) when the
    // deletion runs to completion and releases the fence. Only the epoch can tell it is stale.
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    let atRead!: () => void;
    const reachedRead = new Promise<void>((res) => { atRead = res; });
    db.onSettingsRead = async () => { db.onSettingsRead = undefined; atRead(); await gate; };
    const inFlight = POST(new NextRequest('http://localhost/api/admin/set-user-profile?password=pw', {
      method: 'POST',
      body: JSON.stringify({ email: OWNER, naicsCodes: ['236220'], vault: { uei: 'ABCDEFGHJKL1' } }),
    }));
    await reachedRead;

    await deleteAllVaultData(sweepClient(), OWNER);
    expect(kvState.leases.size).toBe(0);
    release();

    const res = await inFlight;
    expect(res.status).toBe(409);
    expect(db.identityWrites).toHaveLength(0);
    expect(db.settingsWrites).toBe(0);
  });

  it('flag off: unchanged (no fence involved)', async () => {
    vi.stubEnv('VAULT_COMPLETE_DELETION', '');
    kvState.leases.set('anything', 'x');
    const res = await POST(restore());
    expect(res.status).toBe(200);
    expect(db.identityWrites).toHaveLength(1);
  });
});
