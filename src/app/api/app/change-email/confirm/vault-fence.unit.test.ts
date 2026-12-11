/**
 * change-email/confirm captures the deletion epoch for BOTH addresses and maps a Vault write-fence
 * refusal from reKeyAccountEmail to 409 (busy / deleted) or 503 (fence unavailable) with nothing
 * moved, nothing billed, nobody emailed and the change marked failed (retryable).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  logUpdates: [] as Array<Record<string, unknown>>,
  rowUpdates: [] as string[],
  stripeCalls: 0,
  onExecuting: undefined as (() => Promise<void>) | undefined,
}));

vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
vi.mock('@/lib/mindy/stripe-rekey-email', () => ({
  updateStripeCustomerEmail: async () => { state.stripeCalls++; return { ok: true, updated: [], skipped: false }; },
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/two-factor-session', () => ({ createMIAuthSessionToken: () => 'session-token' }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { admin: { listUsers: async () => ({ data: { users: [] } }), updateUserById: async () => ({ error: null }) } },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      let updating: Record<string, unknown> | null = null;
      q.select = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.contains = () => q;
      q.update = (p: Record<string, unknown>) => { updating = p; if (table === 'email_change_log') state.logUpdates.push(p); return q; };
      q.eq = () => {
        if (updating && table !== 'email_change_log') {
          state.rowUpdates.push(table);
          return Promise.resolve({ error: null, count: 1 });
        }
        return q;
      };
      q.maybeSingle = async () => {
        if (table === 'email_change_log') {
          return { data: { id: 'log-1', old_email: 'old@acme.com', new_email: 'new@acme.com', status: 'pending', verify_expires_at: null }, error: null };
        }
        return { data: null, error: null };
      };
      q.then = (res: (v: unknown) => unknown) => (async () => {
        if (table === 'email_change_log' && updating?.status === 'executing' && state.onExecuting) await state.onExecuting();
        return { data: [], error: null };
      })().then(res);
      return q;
    },
  }),
}));

import { POST } from './route';
import { fakeKv } from '@/lib/vault/fake-kv.testing';
import { acquireVaultWriteLease } from '@/lib/vault/write-fence';
import { deleteAllVaultData } from '@/lib/vault/vault-data';

const call = () => POST(new NextRequest('https://getmindy.ai/api/app/change-email/confirm', { method: 'POST', body: JSON.stringify({ token: 't' }) }));
const sweepClient = () => ({
  storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ data: [], error: null }) }) },
  from: () => ({ delete: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
}) as never;

beforeEach(() => {
  fakeKv.reset();
  Object.assign(state, { logUpdates: [], rowUpdates: [], stripeCalls: 0, onExecuting: undefined });
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.stubEnv('VAULT_COMPLETE_DELETION', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/app/change-email/confirm Vault write fences', () => {
  it('moves the account when no deletion is involved, holding and releasing both leases', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(state.rowUpdates).toContain('user_identity_profile');
    expect(fakeKv.leases.size).toBe(0);
  });

  it('409 and nothing moved while either owner\'s deletion lease is held; the change is marked failed (retryable); no billing change', async () => {
    const held = await acquireVaultWriteLease('old@acme.com');
    const res = await call();
    expect(res.status).toBe(409);
    expect(state.rowUpdates).toEqual([]);
    expect(state.stripeCalls).toBe(0);
    expect(state.logUpdates.at(-1)).toMatchObject({ status: 'failed' });
    if (held.ok) await held.release();
    expect(fakeKv.leases.size).toBe(0);
  });

  it('409 when a Vault deletion finishes after the epochs were captured and before the move', async () => {
    state.onExecuting = async () => { state.onExecuting = undefined; await deleteAllVaultData(sweepClient(), 'new@acme.com'); };
    const res = await call();
    expect(res.status).toBe(409);
    expect(state.rowUpdates).toEqual([]);
    expect(state.stripeCalls).toBe(0);
    expect(state.logUpdates.at(-1)).toMatchObject({ status: 'failed' });
    expect(fakeKv.leases.size).toBe(0);
  });

  it('503 and nothing moved when the fence store is unavailable', async () => {
    fakeKv.failLease = true;
    const res = await call();
    expect(res.status).toBe(503);
    expect(state.rowUpdates).toEqual([]);
    expect(state.stripeCalls).toBe(0);
  });
});
