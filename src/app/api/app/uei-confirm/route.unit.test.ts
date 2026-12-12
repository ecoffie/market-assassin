import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { acquireVaultWriteLease } from '@/lib/vault/write-fence';

vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
import { fakeKv } from '@/lib/vault/fake-kv.testing';
import { deleteAllVaultData } from '@/lib/vault/vault-data';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  idRows: [] as Row[],
  onIdentityRead: undefined as (() => Promise<void> | void) | undefined,
  onIdentityWrite: undefined as (() => Promise<void> | void) | undefined,
  onAuth: undefined as (() => Promise<void>) | undefined,
}));

function fakeSupabase() {
  return {
    from(table: string) {
      if (table !== 'user_identity_profile') throw new Error(`unexpected table ${table}`);
      let op: 'select' | 'insert' | 'update' | null = null;
      let payload: Row = {};
      const filters: Array<(r: Row) => boolean> = [];
      const exec = async () => {
        if (op === 'select') {
          if (state.onIdentityRead) await state.onIdentityRead();
          return { data: state.idRows.filter((r) => filters.every((f) => f(r))), error: null };
        }
        if (op === 'insert') {
          if (state.onIdentityWrite) await state.onIdentityWrite();
          state.idRows.push({ ...payload });
          return { data: null, error: null };
        }
        if (op === 'update') {
          if (state.onIdentityWrite) await state.onIdentityWrite();
          const hit = state.idRows.filter((r) => filters.every((f) => f(r)));
          hit.forEach((r) => Object.assign(r, payload));
          return { data: null, count: hit.length, error: null };
        }
        return { data: null, error: null };
      };
      const q: Record<string, unknown> = {
        select() { op = 'select'; return q; },
        insert(p: Row) { op = 'insert'; payload = p; return q; },
        update(p: Row) { op = 'update'; payload = p; return q; },
        ilike(col: string, pat: string) {
          const target = pat.replace(/\\(.)/g, '$1').toLowerCase();
          filters.push((r) => String(r[col] ?? '').toLowerCase() === target);
          return q;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return q;
        },
        or(expr: string) {
          if (expr === 'uei.is.null,uei.eq.') filters.push((r) => r.uei == null || r.uei === '');
          return q;
        },
        limit() { return q; },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
          return exec().then(res, rej);
        },
      };
      return q;
    },
  };
}

vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) => {
    if (state.onAuth) await state.onAuth();
    return email ? { authenticated: true, email: String(email).toLowerCase() } : { authenticated: false, error: 'Unauthorized' };
  },
}));
vi.mock('@/lib/app/workspace', () => ({
  getAppSupabase: () => fakeSupabase(),
  resolveActiveWorkspace: async () => ({ workspaceId: 'ws-own', asClient: false }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, resetAt: Date.now() + 60_000 }),
  rateLimitResponse: () => new Response('rate limited', { status: 429 }),
}));
vi.mock('@/lib/identity/uei-mirror', () => ({
  resolveCompanyUei: async () => ({
    class: 'clear',
    reason: 'name_unique',
    query: 'acme',
    candidates: [{ uei: 'AAAAAAAAAAA1', legalName: 'ACME LLC', dba: null, state: 'VA', city: 'Reston', naics: ['541512'], score: 95, matchReasons: ['exact'] }],
  }),
}));

const { POST } = await import('./route');

const call = (body: unknown) =>
  POST(new NextRequest('https://getmindy.ai/api/app/uei-confirm', { method: 'POST', body: JSON.stringify(body) }));

const confirmPayload = {
  email: 'jo@acme.com',
  action: 'yes',
  uei: 'AAAAAAAAAAA1',
  name: 'Acme LLC',
};

beforeEach(() => {
  vi.unstubAllEnvs();
  fakeKv.leases.clear();
  fakeKv.failLease = false;
  state.idRows = [];
  state.onIdentityRead = undefined;
  state.onIdentityWrite = undefined;
  state.onAuth = undefined;
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/app/uei-confirm — Vault write fence (VAULT_COMPLETE_DELETION on)', () => {
  beforeEach(() => vi.stubEnv('VAULT_COMPLETE_DELETION', 'true'));

  it('refuses with 409 while the owner delete lease is held without reading or creating user_identity_profile, then succeeds once released', async () => {
    const readSpy = vi.fn();
    state.onIdentityRead = readSpy;

    const lease = await acquireVaultWriteLease('jo@acme.com');
    expect(lease.ok).toBe(true);
    if (!lease.ok) return;

    const blocked = await call(confirmPayload);
    const blockedJson = await blocked.json();
    expect(blocked.status).toBe(409);
    expect(blockedJson.success).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();
    expect(state.idRows).toHaveLength(0);

    await lease.release();

    const ok = await call(confirmPayload);
    const okJson = await ok.json();
    expect(ok.status).toBe(200);
    expect(okJson).toEqual({ success: true, status: 'confirmed' });
    expect(state.idRows).toEqual([expect.objectContaining({ user_email: 'jo@acme.com', uei: 'AAAAAAAAAAA1', uei_source: 'user_entered' })]);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('holds the owner lease across BOTH the identity read and the identity write', async () => {
    let heldDuringRead = false;
    let heldDuringWrite = false;
    state.onIdentityRead = async () => {
      const probe = await acquireVaultWriteLease('jo@acme.com');
      heldDuringRead = !probe.ok && probe.busy;
      if (probe.ok) await probe.release();
    };
    state.onIdentityWrite = async () => {
      const probe = await acquireVaultWriteLease('jo@acme.com');
      heldDuringWrite = !probe.ok && probe.busy;
      if (probe.ok) await probe.release();
    };

    const res = await call(confirmPayload);
    expect(res.status).toBe(200);
    expect(heldDuringRead).toBe(true);
    expect(heldDuringWrite).toBe(true);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('fails closed with 503 when the write fence store is unavailable', async () => {
    fakeKv.failLease = true;
    const res = await call(confirmPayload);
    const j = await res.json();
    expect(res.status).toBe(503);
    expect(j.success).toBe(false);
    expect(state.idRows).toHaveLength(0);
  });

  it('refuses with 409 (not 503) when the Vault deletion finished while the request was authenticating: nothing read, nothing created', async () => {
    const readSpy = vi.fn();
    state.onIdentityRead = readSpy;
    state.onAuth = async () => {
      state.onAuth = undefined;
      await deleteAllVaultData({
        storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
        from: () => ({ delete: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
      } as never, 'jo@acme.com');
    };
    const res = await call(confirmPayload);
    expect(res.status).toBe(409);
    expect(readSpy).not.toHaveBeenCalled();
    expect(state.idRows).toHaveLength(0);
    expect(fakeKv.leases.size).toBe(0);
  });
});
