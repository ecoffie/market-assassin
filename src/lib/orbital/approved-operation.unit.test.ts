/**
 * The approved-operation runner rejects everyone but the owner, anything off the allowlist,
 * and any client URL or params. One claim runs the fixed cron call once.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildState, validateStatusWrite, type Gathered } from './state';
import {
  OPERATION_ABORT_MS,
  OPERATION_ISSUE,
  SYNC_GOV_BUYER_ENTITIES_ID,
  memoryOperationStore,
  operationItemKey,
  operationOrigin,
  postOperationEvidence,
  runApprovedOperation,
  supabaseOperationStore,
  type OperationApprover,
  type OperationEvidence,
  type OperationStore,
  type OrbitalItemRow,
} from './approved-operation';

const SECRET = 'cron-secret-test-value';
const OWNER: OperationApprover = { email: 'eric@govcongiants.com', aal: 'aal2' };
const NOW = '2025-06-02T14:00:00.000Z';
const ORIGIN = 'http://127.0.0.1:9';
const URL = `${ORIGIN}/api/cron/sync-gov-buyer-data?pull=entities`;
const KEY = operationItemKey(SYNC_GOV_BUYER_ENTITIES_ID);

const saved = {
  cron: process.env.CRON_SECRET,
  owners: process.env.ORBITAL_OWNER_EMAILS,
  nodeEnv: process.env.NODE_ENV,
  site: process.env.NEXT_PUBLIC_SITE_URL,
  prodUrl: process.env.VERCEL_PROJECT_PRODUCTION_URL,
  vercelUrl: process.env.VERCEL_URL,
};

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  process.env.ORBITAL_OWNER_EMAILS = 'eric@govcongiants.com';
  process.env.NODE_ENV = 'test';
  delete process.env.NEXT_PUBLIC_SITE_URL;
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  delete process.env.VERCEL_URL;
});

afterEach(() => {
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore('CRON_SECRET', saved.cron);
  restore('ORBITAL_OWNER_EMAILS', saved.owners);
  restore('NODE_ENV', saved.nodeEnv);
  restore('NEXT_PUBLIC_SITE_URL', saved.site);
  restore('VERCEL_PROJECT_PRODUCTION_URL', saved.prodUrl);
  restore('VERCEL_URL', saved.vercelUrl);
});

function deps(store: OperationStore, fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  return { store, fetch: fetchImpl, origin: ORIGIN, now: () => NOW, ...extra };
}

function run(store: OperationStore, fetchImpl: typeof fetch, body?: unknown, approver: OperationApprover | null = OWNER, itemId = SYNC_GOV_BUYER_ENTITIES_ID) {
  return runApprovedOperation(itemId, approver, body, deps(store, fetchImpl));
}

function noopFetch() {
  return vi.fn(() => {
    throw new Error('fetch must not be called');
  });
}

const blankRow = (over: Partial<OrbitalItemRow> = {}): OrbitalItemRow => ({
  key: KEY, kind: 'item', state: 'running', job: SYNC_GOV_BUYER_ENTITIES_ID,
  data: { claim_id: 'claim-1', approver: 'owner' }, updated_at: NOW, updated_by: 'owner', ...over,
});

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
      if (!result.ok && result.code !== 'evidence-not-saved') {
        expect(result.code).toBe('not-owner');
        expect(result.outcome).toBe('rejected-not-run');
      }
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(KEY)).toBeNull();
  });

  it('rejects an operation id that is not on the allowlist', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const result = await run(store, fetchImpl, { operationId: 'not-an-operation' }, OWNER, 'not-an-operation');
    expect(result).toMatchObject({ ok: false, code: 'not-allowlisted', outcome: 'rejected-not-run' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects a client-supplied URL', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    const result = await run(store, fetchImpl, {
      operationId: SYNC_GOV_BUYER_ENTITIES_ID,
      url: 'https://evil.example/api/cron/sync-gov-buyer-data?pull=both',
    });
    expect(result).toMatchObject({ ok: false, code: 'rejected-client', outcome: 'rejected-not-run' });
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
    expect(again).toMatchObject({ ok: false, code: 'replay', outcome: 'rejected-not-run' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await store.read(KEY)).toMatchObject({ state: 'ok', data: { result: 'first-run', outcome: 'ok' } });
  });

  it('a seeded running row is in-flight and does not fetch', async () => {
    const store = memoryOperationStore([blankRow()]);
    const fetchImpl = noopFetch();
    const result = await run(store, fetchImpl);
    expect(result).toMatchObject({ ok: false, code: 'in-flight', outcome: 'rejected-not-run' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await store.read(KEY))?.state).toBe('running');
  });

  it('a thrown fetch is unknown and still consumes the claim', async () => {
    const store = memoryOperationStore();
    const fetchImpl = vi.fn(async () => { throw new Error(`socket ${SECRET}`); });
    const result = await run(store, fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.outcome).toBe('unknown');
    expect(result.evidence.http_status).toBeNull();
    expect(result.evidence.result).not.toContain(SECRET);
    expect(result.evidence.result).toContain('[redacted]');
    const again = await run(store, fetchImpl);
    expect(again).toMatchObject({ ok: false, code: 'replay' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a non-2xx response is failed, and a 3xx is not followed', async () => {
    const failed = memoryOperationStore();
    const failFetch = vi.fn(async () => new Response('nope', { status: 500 }));
    const failure = await run(failed, failFetch);
    expect(failure.ok).toBe(true);
    if (!failure.ok) return;
    expect(failure.evidence).toMatchObject({ outcome: 'failed', http_status: 500 });
    expect((await failed.read(KEY))?.state).toBe('failed');

    const redirected = memoryOperationStore();
    const redir = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://evil.example/steal' } }));
    const hop = await run(redirected, redir);
    expect(hop.ok).toBe(true);
    if (!hop.ok) return;
    expect(hop.evidence).toMatchObject({ outcome: 'failed', http_status: 302 });
    expect(redir).toHaveBeenCalledTimes(1);
    expect(redir.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('an unset or short CRON_SECRET does not claim or fetch', async () => {
    const store = memoryOperationStore();
    const fetchImpl = noopFetch();
    delete process.env.CRON_SECRET;
    const missing = await run(store, fetchImpl);
    expect(missing).toMatchObject({ ok: false, code: 'misconfigured', outcome: 'rejected-not-run' });
    process.env.CRON_SECRET = 'short';
    const short = await run(store, fetchImpl);
    expect(short).toMatchObject({ ok: false, code: 'misconfigured', outcome: 'rejected-not-run' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await store.read(KEY)).toBeNull();
  });

  it('a failed final write returns evidence-not-saved with the redacted result', async () => {
    const inner = memoryOperationStore();
    const store: OperationStore = {
      insert: (row) => inner.insert(row),
      read: (key) => inner.read(key),
      compareAndSet: async () => 'miss',
    };
    const fetchImpl = vi.fn(async () => new Response(`ran ${SECRET}`, { status: 200 }));
    const result = await run(store, fetchImpl);
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== 'evidence-not-saved') throw new Error('expected evidence-not-saved');
    expect(result.evidence.http_status).toBe(200);
    expect(result.evidence.outcome).toBe('ok');
    expect(result.evidence.result).toContain('[redacted]');
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a thrown final write still returns evidence-not-saved with the redacted status and result', async () => {
    const inner = memoryOperationStore();
    const store: OperationStore = {
      insert: (row) => inner.insert(row),
      read: (key) => inner.read(key),
      compareAndSet: async () => { throw new Error(`write failed ${SECRET}`); },
    };
    const fetchImpl = vi.fn(async () => new Response(`ran ${SECRET}`, { status: 200 }));
    // A rethrow from the catch fails this await. Dropping `evidence` fails the field checks below.
    const result = await run(store, fetchImpl);
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== 'evidence-not-saved') throw new Error('expected evidence-not-saved');
    expect(result.evidence).toMatchObject({ http_status: 200, outcome: 'ok' });
    expect(result.evidence.result).toContain('[redacted]');
    expect(result.evidence.result).not.toContain(SECRET);
    expect(result.message).toContain('[redacted]');
    expect(result.message).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('calls the fixed entity pull and records redacted evidence without the email', async () => {
    const store = memoryOperationStore();
    const leaked = `ok ${SECRET} contact person@example.com phone 202-555-0100 ${'x'.repeat(900)}`;
    const fetchImpl = vi.fn(async () => new Response(leaked, { status: 200 }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await run(store, fetchImpl, { operationId: SYNC_GOV_BUYER_ENTITIES_ID }, { ...OWNER, id: 'user-123' });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
      expect(fetchImpl.mock.calls[0]?.[0]).toBe(URL);
      expect(init.method).toBe('GET');
      expect(init.headers).toEqual({ authorization: `Bearer ${SECRET}` });
      expect(init.cache).toBe('no-store');
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(URL).not.toContain(SECRET);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.evidence).toMatchObject({
        item_id: SYNC_GOV_BUYER_ENTITIES_ID,
        orbital_key: KEY,
        operation_id: SYNC_GOV_BUYER_ENTITIES_ID,
        params: { pull: 'entities' },
        approver: 'user-123',
        approved_at: NOW,
        outcome: 'ok',
        http_status: 200,
      });
      expect(result.evidence.result.length).toBeLessThanOrEqual(500);
      expect(result.evidence.result).not.toContain(SECRET);
      expect(result.evidence.result).not.toContain('person@example.com');
      expect(result.evidence.result).not.toContain('202-555-0100');
      expect(result.evidence.result).toContain('[redacted]');
      expect(result.evidence.result).toContain('[email removed]');
      const stored = await store.read(KEY);
      expect(stored).toMatchObject({ state: 'ok', updated_by: 'user-123', data: { approver: 'user-123', outcome: 'ok' } });
      const packed = JSON.stringify({ result, stored });
      expect(packed).not.toContain(SECRET);
      expect(packed).not.toContain('eric@');
      expect(packed).not.toContain('person@example.com');
      expect(JSON.stringify(log.mock.calls) + JSON.stringify(err.mock.calls)).not.toContain(SECRET);
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });

  it('with no user id the stored approver is owner', async () => {
    const store = memoryOperationStore();
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const result = await run(store, fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.approver).toBe('owner');
    expect(JSON.stringify(await store.read(KEY))).not.toContain('@');
  });

  it('stops reading the body after 8 KB', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1000;
        controller.enqueue(new Uint8Array(1000).fill(120));
        if (pulled >= 20_000) controller.close();
      },
    });
    const store = memoryOperationStore();
    const fetchImpl = vi.fn(async () => new Response(stream, { status: 200 }));
    const result = await run(store, fetchImpl);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.result.length).toBeLessThanOrEqual(500);
    expect(pulled).toBeLessThanOrEqual(9_000);
  });

  it('the status writer cannot emit or delete the claim key, and the board does not render it', () => {
    const bodies = [
      { kind: 'item', id: SYNC_GOV_BUYER_ENTITIES_ID, phase: 'queue' },
      { kind: 'item', id: 'op:sync-gov-buyer-entities', phase: 'queue' },
      { kind: 'item', id: KEY, phase: 'eric' },
      { kind: 'delete_item', id: SYNC_GOV_BUYER_ENTITIES_ID },
      { kind: 'delete_item', id: 'op:sync-gov-buyer-entities' },
      { kind: 'delete_item', id: KEY },
    ];
    for (const body of bodies) {
      const v = validateStatusWrite(body, NOW, 'admin');
      if (v.ok) expect(v.row.key).not.toBe(KEY);
    }
    const item = validateStatusWrite({ kind: 'item', id: SYNC_GOV_BUYER_ENTITIES_ID, phase: 'queue' }, NOW, 'admin');
    expect(item.ok).toBe(true);
    if (item.ok) expect(item.row.key).toBe(`item:${SYNC_GOV_BUYER_ENTITIES_ID}`);
    const gathered: Gathered = {
      now: NOW, prodSha: null, open: [], merged: [], cron: { runs: 0, failures: 0, by_job: [] }, credentialHealth: null,
      openIncidents: 0, alertFires24h: 0, releaseChatUrl: null, githubMode: 'anonymous',
      shipped: { today: 0, d7: 0, d30: 0, reverts_30d: 0, today_starts_at: NOW },
      status: [
        { key: KEY, kind: 'item', state: 'ok', job: 'sync-gov-buyer-entities', data: { operation_id: SYNC_GOV_BUYER_ENTITIES_ID }, updated_at: NOW, updated_by: 'owner' },
        { key: 'item:pr-9', kind: 'item', state: 'queue', job: 'Real card', data: { title: 'Real card' }, updated_at: NOW, updated_by: 'admin' },
      ],
    };
    const board = buildState(gathered);
    expect(board.items.map((i) => i.id)).toEqual(['pr-9']);
    expect(JSON.stringify(board.items)).not.toContain(SYNC_GOV_BUYER_ENTITIES_ID);
  });

  it('the supabase claim inserts and does not update a finished row', async () => {
    const existing: OrbitalItemRow = blankRow({ state: 'ok', data: { result: 'kept' } });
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
                return Promise.resolve({ data: [], error: null });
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
    expect(updates).toBe(0);
    expect(eqs).toEqual([]);
    expect(inserts).toBe(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existing.data).toEqual({ result: 'kept' });
  });

  it('the final supabase write filters on data->>claim_id', async () => {
    const eqs: Array<[string, string]> = [];
    let written: OrbitalItemRow | null = null;
    const client = {
      from(table: string) {
        expect(table).toBe('orbital_status');
        return {
          update(row: OrbitalItemRow) {
            written = row;
            eqs.length = 0;
            const api = {
              eq(column: string, value: string) {
                eqs.push([column, value]);
                return api;
              },
              select() {
                const claim = eqs.find(([column]) => column === 'data->>claim_id');
                const state = eqs.find(([column]) => column === 'state');
                const key = eqs.find(([column]) => column === 'key');
                const matches = claim?.[1] === row.data.claim_id && state?.[1] === 'running' && key?.[1] === row.key;
                return Promise.resolve({ data: matches ? [{ key: row.key }] : [], error: null });
              },
            };
            return api;
          },
          insert() {
            return Promise.resolve({ error: null });
          },
          select() {
            return { eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) };
          },
        };
      },
    };
    const fetchImpl = vi.fn(async () => new Response(`ran ${SECRET}`, { status: 200 }));
    const result = await runApprovedOperation(SYNC_GOV_BUYER_ENTITIES_ID, OWNER, undefined, {
      ...deps(memoryOperationStore(), fetchImpl),
      store: supabaseOperationStore(client as never),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.evidence.http_status).toBe(200);
    expect(result.evidence.result).toContain('[redacted]');
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(eqs).toContainEqual(['key', KEY]);
    expect(eqs).toContainEqual(['state', 'running']);
    const claim = eqs.find(([column]) => column === 'data->>claim_id');
    expect(claim?.[1]).toBe(written?.data.claim_id);
    expect(claim?.[1]).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('origin uses the site URL, never VERCEL_URL, and refuses loopback in production', () => {
    expect(operationOrigin({ NODE_ENV: 'test' } as NodeJS.ProcessEnv)).toEqual({ ok: true, origin: 'http://127.0.0.1:3000' });
    expect(operationOrigin({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toEqual({ ok: false, message: expect.stringMatching(/https/) });
    expect(operationOrigin({ NODE_ENV: 'test', NEXT_PUBLIC_SITE_URL: 'https://mindy.example/app' } as NodeJS.ProcessEnv)).toEqual({ ok: true, origin: 'https://mindy.example' });
    expect(operationOrigin({ NODE_ENV: 'test', VERCEL_URL: 'preview-abc.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'prod.example' } as NodeJS.ProcessEnv)).toEqual({ ok: true, origin: 'https://prod.example' });
    expect(operationOrigin({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'http://mindy.example' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(operationOrigin({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://127.0.0.1' } as NodeJS.ProcessEnv).ok).toBe(false);
    expect(operationOrigin({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://localhost' } as NodeJS.ProcessEnv).ok).toBe(false);
    const src = readFileSync(join(__dirname, 'approved-operation.ts'), 'utf8');
    expect(src).not.toContain('VERCEL_URL');
    expect(src).not.toContain('getmindy.ai');
    expect(src).not.toMatch(/console\./);
    expect(OPERATION_ABORT_MS).toBe(280_000);
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261129_orbital_status.sql'), 'utf8');
    expect(sql).not.toMatch(/CHECK\s*\(\s*key/i);
    expect(sql).toMatch(/kind\s+text NOT NULL CHECK \(kind IN \('agent', 'item', 'batch'\)\)/);
  });

  it('posts a redacted comment on issue 2888 and skips when there is no token', async () => {
    const evidence: OperationEvidence = {
      item_id: SYNC_GOV_BUYER_ENTITIES_ID,
      orbital_key: KEY,
      operation_id: SYNC_GOV_BUYER_ENTITIES_ID,
      params: { pull: 'entities' },
      approver: 'owner',
      approved_at: NOW,
      outcome: 'ok',
      http_status: 200,
      result: `done ${SECRET} person@example.com`,
    };
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 201 }));
    const posted = await postOperationEvidence(evidence, { fetch: fetchImpl, token: 'gh-token' });
    expect(posted).toEqual({ posted: true });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/repos/ecoffie/market-assassin/issues/${OPERATION_ISSUE}/comments`);
    const body = JSON.parse(String(init.body)) as { body: string };
    expect(body.body).not.toContain(SECRET);
    expect(body.body).not.toContain('person@example.com');
    expect(body.body).not.toContain('eric@');
    expect(body.body).toContain('approver: owner');
    expect(body.body).toContain('outcome: ok');
    expect(await postOperationEvidence(evidence, { fetch: fetchImpl, token: null })).toEqual({ posted: false });
  });
});
