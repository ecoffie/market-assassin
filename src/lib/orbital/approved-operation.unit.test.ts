/**
 * The approved-operation runner rejects everyone but the owner, anything off the allowlist,
 * and any client URL or params. One claim runs the fixed cron call once.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYNC_GOV_BUYER_ENTITIES_ID,
  memoryOperationStore,
  operationItemKey,
  operationOrigin,
  runApprovedOperation,
  supabaseOperationStore,
  type OperationApprover,
  type OperationStore,
  type OrbitalItemRow,
} from './approved-operation';

const SECRET = 'cron-secret-test-value';
const OWNER: OperationApprover = { email: 'eric@govcongiants.com', aal: 'aal2' };
const NOW = '2026-12-02T14:00:00.000Z';
const ORIGIN = 'http://127.0.0.1:9';
const URL = `${ORIGIN}/api/cron/sync-gov-buyer-data?pull=entities`;
const KEY = operationItemKey(SYNC_GOV_BUYER_ENTITIES_ID);

const saved = {
  cron: process.env.CRON_SECRET,
  owners: process.env.ORBITAL_OWNER_EMAILS,
};

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  process.env.ORBITAL_OWNER_EMAILS = 'eric@govcongiants.com';
});

afterEach(() => {
  if (saved.cron === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved.cron;
  if (saved.owners === undefined) delete process.env.ORBITAL_OWNER_EMAILS;
  else process.env.ORBITAL_OWNER_EMAILS = saved.owners;
});

function deps(store: OperationStore, fetchImpl: typeof fetch) {
  return { store, fetch: fetchImpl, origin: ORIGIN, now: () => NOW };
}

function run(store: OperationStore, fetchImpl: typeof fetch, body?: unknown, approver: OperationApprover | null = OWNER, itemId = SYNC_GOV_BUYER_ENTITIES_ID) {
  return runApprovedOperation(itemId, approver, body, deps(store, fetchImpl));
}

function noopFetch() {
  return vi.fn(() => {
    throw new Error('fetch must not be called');
  });
}

describe('runApprovedOperation', () => {
  it('rejects a non-owner, an aal1 session, a token with no aal, and a missing approver', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const cases: Array<OperationApprover | null> = [
      { email: 'other@example.com', aal: 'aal2' },
      { email: 'eric@govcongiants.com', aal: 'aal1' },
      { email: 'eric@govcongiants.com', aal: null },
      null,
    ];
    for (const approver of cases) {
      const result = await run(store, fetchImpl, { operationId: SYNC_GOV_BUYER_ENTITIES_ID }, approver);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('not-owner');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(KEY)).toBeNull();
  });

  it('rejects an operation id that is not on the allowlist', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const result = await run(store, fetchImpl, { operationId: 'not-an-operation' }, OWNER, 'not-an-operation');
    expect(result).toMatchObject({ ok: false, code: 'not-allowlisted' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(operationItemKey('not-an-operation'))).toBeNull();
  });

  it('rejects a client-supplied URL', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const result = await run(store, fetchImpl, {
      operationId: SYNC_GOV_BUYER_ENTITIES_ID,
      url: 'https://evil.example/api/cron/sync-gov-buyer-data?pull=both',
    });
    expect(result).toMatchObject({ ok: false, code: 'rejected-client' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(KEY)).toBeNull();
  });

  it('rejects client-supplied params or method', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const bodies = [
      { operationId: SYNC_GOV_BUYER_ENTITIES_ID, params: { pull: 'both' } },
      { operationId: SYNC_GOV_BUYER_ENTITIES_ID, method: 'POST' },
      { operationId: SYNC_GOV_BUYER_ENTITIES_ID, pull: 'contacts' },
    ];
    for (const body of bodies) {
      const result = await run(store, fetchImpl, body);
      expect(result).toMatchObject({ ok: false, code: 'rejected-client' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(KEY)).toBeNull();
  });

  it('rejects a replay after a finished run and does not call fetch again', async () => {
    const store = memoryOperationStore();
    const fetchImpl = vi.fn(async () => new Response('first-run', { status: 202 }));
    const first = await run(store, fetchImpl);
    expect(first.ok).toBe(true);
    const again = await run(store, fetchImpl, { operationId: SYNC_GOV_BUYER_ENTITIES_ID });
    expect(again).toMatchObject({ ok: false, code: 'replay' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await store.read(KEY)).toMatchObject({ state: 'done', data: { result: 'first-run' } });
  });

  it('a second concurrent run is rejected while the first call is in flight', async () => {
    const store = memoryOperationStore();
    let release: (response: Response) => void = () => {};
    const hung = new Promise<Response>((resolve) => { release = resolve; });
    const fetchImpl = vi.fn(() => hung);
    // Start both before awaiting so both reach the claim. The insert is the atomic claim.
    const first = run(store, fetchImpl);
    const second = run(store, fetchImpl);
    await expect(second).resolves.toMatchObject({ ok: false, code: 'in-flight' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    release(new Response('{"success":true}', { status: 200 }));
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('calls the fixed entity pull and records redacted evidence', async () => {
    const store = memoryOperationStore();
    const leaked = `ok ${SECRET} contact person@example.com phone 202-555-0100 ${'x'.repeat(900)}`;
    const fetchImpl = vi.fn(async () => new Response(leaked, { status: 200 }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await run(store, fetchImpl, { operationId: SYNC_GOV_BUYER_ENTITIES_ID });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0]).toEqual([
        URL,
        {
          method: 'GET',
          headers: { authorization: `Bearer ${SECRET}` },
          cache: 'no-store',
          redirect: 'manual',
        },
      ]);
      expect(URL).not.toContain(SECRET);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.evidence).toMatchObject({
        item_id: SYNC_GOV_BUYER_ENTITIES_ID,
        orbital_key: KEY,
        operation_id: SYNC_GOV_BUYER_ENTITIES_ID,
        params: { pull: 'entities' },
        approver: 'eric@govcongiants.com',
        approved_at: NOW,
        http_status: 200,
      });
      expect(result.evidence.result.length).toBeLessThanOrEqual(500);
      expect(result.evidence.result).not.toContain(SECRET);
      expect(result.evidence.result).not.toContain('person@example.com');
      expect(result.evidence.result).not.toContain('202-555-0100');
      expect(result.evidence.result).toContain('[redacted]');
      expect(result.evidence.result).toContain('[email removed]');
      expect(result.evidence.result).toContain('[phone removed]');
      const stored = await store.read(KEY);
      expect(stored).toMatchObject({
        state: 'done',
        updated_by: 'owner',
        data: {
          operation_id: SYNC_GOV_BUYER_ENTITIES_ID,
          params: { pull: 'entities' },
          approver: 'eric@govcongiants.com',
          approved_at: NOW,
          http_status: 200,
        },
      });
      const packed = JSON.stringify({ result, stored });
      expect(packed).not.toContain(SECRET);
      expect(packed.toLowerCase()).not.toContain('bearer');
      for (const spy of [log, err, info, warn]) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
      }
    } finally {
      log.mockRestore();
      err.mockRestore();
      info.mockRestore();
      warn.mockRestore();
    }
  });

  it('the supabase claim updates only while state is ready, and a finished row is a replay', async () => {
    const existing: OrbitalItemRow = {
      key: KEY,
      kind: 'item',
      state: 'done',
      job: SYNC_GOV_BUYER_ENTITIES_ID,
      data: { result: 'kept' },
      updated_at: NOW,
      updated_by: 'owner',
    };
    const eqs: Array<[string, string]> = [];
    let updates = 0;
    let inserts = 0;
    const client = {
      from(table: string) {
        expect(table).toBe('orbital_status');
        return {
          update() {
            updates += 1;
            const filters: Record<string, string> = {};
            const api = {
              eq(column: string, value: string) {
                filters[column] = value;
                eqs.push([column, value]);
                return api;
              },
              select() {
                const matches = existing.key === filters.key && existing.state === filters.state;
                return Promise.resolve({ data: matches ? [{ key: existing.key }] : [], error: null });
              },
            };
            return api;
          },
          insert() {
            inserts += 1;
            return Promise.resolve({ error: { code: '23505', message: 'duplicate key' } });
          },
          select() {
            return { eq: () => ({ maybeSingle: () => Promise.resolve({ data: existing, error: null }) }) };
          },
        };
      },
    };
    const fetchImpl = noopFetch();
    const result = await runApprovedOperation(SYNC_GOV_BUYER_ENTITIES_ID, OWNER, undefined, {
      ...deps(memoryOperationStore(), fetchImpl),
      store: supabaseOperationStore(client as never),
    });
    expect(result).toMatchObject({ ok: false, code: 'replay' });
    expect(eqs).toContainEqual(['key', KEY]);
    expect(eqs).toContainEqual(['state', 'ready']);
    expect(updates).toBe(1);
    expect(inserts).toBe(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existing.data).toEqual({ result: 'kept' });
  });

  it('does not bake in a production host', () => {
    expect(operationOrigin({} as NodeJS.ProcessEnv)).toBe('http://127.0.0.1:3000');
    expect(operationOrigin({ VERCEL_URL: 'preview-abc.vercel.app' } as NodeJS.ProcessEnv)).toBe('https://preview-abc.vercel.app');
    const src = readFileSync(join(__dirname, 'approved-operation.ts'), 'utf8');
    expect(src).not.toContain('getmindy.ai');
    expect(src).not.toMatch(/console\./);
  });
});
