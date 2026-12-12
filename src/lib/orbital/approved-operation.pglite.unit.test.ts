/**
 * The claim is a real primary-key insert in Postgres (PGlite), not an in-memory map.
 * Two overlapping runs: one insert wins, the other sees the unique violation and does not fetch.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  SYNC_GOV_BUYER_ENTITIES_ID,
  operationItemKey,
  runApprovedOperation,
  type OperationApprover,
  type OperationStore,
  type OrbitalItemRow,
} from './approved-operation';

const SECRET = 'cron-secret-test-value';
const OWNER: OperationApprover = { email: 'eric@govcongiants.com', aal: 'aal2', id: 'user-123' };
const KEY = operationItemKey(SYNC_GOV_BUYER_ENTITIES_ID);
const db = new PGlite();

function isUnique(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e.code === '23505' || /duplicate key|unique constraint/i.test(String(e.message ?? err));
}

function pgStore(): OperationStore {
  return {
    async compareAndSet(key, expectState, row) {
      const res = await db.query<{ key: string }>(
        `UPDATE orbital_status
            SET kind = $2, state = $3, job = $4, data = $5::jsonb, updated_at = $6, updated_by = $7
          WHERE key = $1 AND state = $8 AND ($9::text IS NULL OR data->>'claim_id' = $9)
          RETURNING key`,
        [key, row.kind, row.state, row.job, JSON.stringify(row.data), row.updated_at, row.updated_by, expectState.state, expectState.claimId ?? null],
      );
      return res.rows.length === 1 ? 'updated' : 'miss';
    },
    async insert(row) {
      try {
        await db.query(
          `INSERT INTO orbital_status (key, kind, state, job, data, updated_at, updated_by)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
          [row.key, row.kind, row.state, row.job, JSON.stringify(row.data), row.updated_at, row.updated_by],
        );
        return 'inserted';
      } catch (err) {
        if (isUnique(err)) return 'conflict';
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
    async read(key) {
      const res = await db.query<OrbitalItemRow>(
        `SELECT key, kind, state, job, data, updated_at, updated_by FROM orbital_status WHERE key = $1`,
        [key],
      );
      const row = res.rows[0];
      if (!row) return null;
      return { ...row, kind: 'item', updated_at: new Date(row.updated_at).toISOString() };
    },
  };
}

beforeAll(async () => {
  process.env.CRON_SECRET = SECRET;
  process.env.ORBITAL_OWNER_EMAILS = 'eric@govcongiants.com';
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;`);
  await db.exec(readFileSync(join(process.cwd(), 'supabase/migrations/20261129_orbital_status.sql'), 'utf8'));
});

describe('operation claim against Postgres', () => {
  it('the op: key inserts, and a second overlapping run does not fetch', async () => {
    const store = pgStore();
    let release: (response: Response) => void = () => {};
    const hung = new Promise<Response>((resolve) => { release = resolve; });
    const fetchImpl = vi.fn(() => hung);
    const first = runApprovedOperation(SYNC_GOV_BUYER_ENTITIES_ID, OWNER, { operationId: SYNC_GOV_BUYER_ENTITIES_ID }, {
      store, fetch: fetchImpl, origin: 'http://127.0.0.1:9', now: () => '2025-06-02T14:00:00.000Z',
    });
    const second = runApprovedOperation(SYNC_GOV_BUYER_ENTITIES_ID, OWNER, { operationId: SYNC_GOV_BUYER_ENTITIES_ID }, {
      store, fetch: fetchImpl, origin: 'http://127.0.0.1:9', now: () => '2025-06-02T14:00:00.000Z',
    });
    await expect(second).resolves.toMatchObject({ ok: false, code: 'in-flight' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:9/api/cron/sync-gov-buyer-data?pull=entities');
    expect((init.headers as { authorization: string }).authorization).toBe(`Bearer ${SECRET}`);
    release(new Response('{"success":true}', { status: 200 }));
    const done = await first;
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.evidence.approver).toBe('user-123');
    expect(done.evidence.outcome).toBe('ok');
    expect(JSON.stringify(done)).not.toContain(SECRET);
    const row = await store.read(KEY);
    expect(row?.key).toBe('op:sync-gov-buyer-entities');
    expect(row?.kind).toBe('item');
    expect(row?.state).toBe('ok');
    expect(JSON.stringify(row)).not.toContain('eric@');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
