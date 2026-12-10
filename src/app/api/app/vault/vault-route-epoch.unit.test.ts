/**
 * Every row-creating Vault route takes its deletion epoch BEFORE authentication, so a Vault deletion
 * that finishes while the request is still authenticating is refused under the lease (409
 * `vault_deleted`) instead of recreating the data. Real route handlers; auth, scope and database are
 * faked and the database records any call so a refused request provably touched nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  onAuth: undefined as (() => Promise<void>) | undefined,
  dbCalls: [] as string[],
  blobs: [] as string[],
}));

vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_r: unknown, email: string) => {
    if (state.onAuth) await state.onAuth();
    return { authenticated: true, email: String(email).toLowerCase() };
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (_k: string, limit: number) => ({ allowed: true, remaining: limit, limit, resetAt: 0 }),
  rateLimitResponse: () => new Response('rate limited', { status: 429 }),
}));
vi.mock('@/lib/chat/chat-acting-scope', async (orig) => ({
  ...(await orig<object>()),
  resolveChatActingScope: async (email: string) => ({ kind: 'own', email }),
}));
vi.mock('@/lib/app/workspace', async (orig) => ({
  ...(await orig<object>()),
  resolveActiveWorkspace: async () => ({ workspaceId: 'ws-own', asClient: false }),
  getAppSupabase: () => recordingDb(),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => recordingDb() }));

function recordingDb() {
  return {
    from: (t: string) => {
      state.dbCalls.push(t);
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'ilike', 'is', 'in', 'or', 'order', 'limit']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null, error: null });
      q.single = async () => ({ data: null, error: null });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], count: 0, error: null }).then(res);
      return q;
    },
    storage: {
      listBuckets: async () => ({ data: [{ name: 'vault-assets' }] }),
      createBucket: async () => ({ error: null }),
      from: () => ({ upload: async (p: string) => { state.blobs.push(p); return { error: null }; }, remove: async () => ({ error: null }) }),
    },
  };
}

import { fakeKv } from '@/lib/vault/fake-kv.testing';
import { deleteAllVaultData } from '@/lib/vault/vault-data';
import { PUT as identityPut } from './identity/route';
import { POST as pastPerformancePost } from './past-performance/route';
import { POST as capabilitiesPost } from './capabilities/route';
import { POST as teamPost } from './team/route';
import { POST as commitPost } from './documents/commit/route';
import { POST as prefillPost } from './prefill/route';
import { POST as documentsPost } from './documents/route';

const ME = 'jo@acme.com';
const json = (method: string, body: unknown) =>
  new NextRequest('https://getmindy.ai/api/app/vault/x', { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

const sweepClient = () => ({
  storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
  from: () => ({ delete: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
}) as never;
const deleteWhileAuthenticating = () => {
  state.onAuth = async () => { state.onAuth = undefined; await deleteAllVaultData(sweepClient(), ME); };
};

beforeEach(() => {
  fakeKv.reset();
  state.onAuth = undefined; state.dbCalls = []; state.blobs = [];
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

const ROUTES: Array<[string, () => Promise<Response>]> = [
  ['identity PUT', () => identityPut(json('PUT', { email: ME, profile: { legal_name: 'Acme LLC' } }))],
  ['past-performance POST', () => pastPerformancePost(json('POST', { email: ME, entry: { contract_title: 'Janitorial', agency: 'VA' } }))],
  ['capabilities POST', () => capabilitiesPost(json('POST', { email: ME, entry: { capability_name: 'Cleaning', description: 'We clean' } }))],
  ['team POST', () => teamPost(json('POST', { email: ME, entry: { full_name: 'Jo Doe', title: 'CEO' } }))],
  ['documents/commit POST', () => commitPost(json('POST', { email: ME, document_id: '0d0d0d0d-1111-4222-8333-444444444444', selections: {} }))],
  ['prefill POST', () => prefillPost(json('POST', { email: ME, uei: 'AAAAAAAAAAA1', identity: { legal_name: 'Acme LLC' } }))],
];

describe('a Vault deletion that finishes while the request authenticates is refused (VAULT_COMPLETE_DELETION on)', () => {
  for (const [name, call] of ROUTES) {
    it(`${name}: 409 vault_deleted, no table touched, lease released`, async () => {
      deleteWhileAuthenticating();
      const res = await call();
      expect(res.status).toBe(409);
      expect(JSON.stringify(await res.json())).toMatch(/deleted/i);
      expect(state.dbCalls).toEqual([]);
      expect(fakeKv.leases.size).toBe(0);
    });
  }

  it('vault/documents POST (upload): 409 vault_deleted, no blob, no row', async () => {
    deleteWhileAuthenticating();
    const form = new FormData();
    form.append('file', new File(['Capability statement for Acme LLC.'], 'cap.txt', { type: 'text/plain' }));
    form.append('email', ME);
    const res = await documentsPost(new NextRequest('https://getmindy.ai/api/app/vault/documents', { method: 'POST', body: form }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, error: expect.stringMatching(/deleted/i) });
    expect(state.blobs).toEqual([]);
    expect(state.dbCalls.filter((t) => t === 'user_boilerplate_docs')).toEqual([]);
    expect(fakeKv.leases.size).toBe(0);
  });

  it('flag off: the same request makes no write-fence KV call at all', async () => {
    vi.stubEnv('VAULT_COMPLETE_DELETION', '');
    const spy = vi.spyOn(fakeKv.kv, 'set');
    const res = await pastPerformancePost(json('POST', { email: ME, entry: { contract_title: 'Janitorial', agency: 'VA' } }));
    expect(res.status).not.toBe(409);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
