// branch-tests-ok: test-only connection adapters; every branch runs in spend-reservation.unit.test.ts and the concurrent suite
/**
 * Test support for spend-reservation.ts.
 *   - pgliteConnect: PGlite is ONE session, so connections are handed out one at a time (a one-connection pool). It
 *     checks the transaction's logic; it cannot show that the lock works, because nothing can overlap.
 *   - pgPoolConnect: a real Postgres server, one pg Pool per "server instance", separate connections. This is the
 *     only kind of test that can show the lock closing the race.
 */
import type { PGlite } from '@electric-sql/pglite';
import { Pool } from 'pg';
import type { Connect, SqlClient } from './spend-reservation';

export const LLM_USAGE_LOG_DDL = `CREATE TABLE IF NOT EXISTS llm_usage_log (id BIGSERIAL PRIMARY KEY, user_email TEXT, tool TEXT NOT NULL, job TEXT,
  provider TEXT, model TEXT, prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, cost_usd NUMERIC(10,5) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now())`;

export function pgliteConnect(pg: PGlite, opts: { failConnect?: boolean; failOn?: RegExp } = {}): Connect {
  let tail: Promise<void> = Promise.resolve();
  return async () => {
    if (opts.failConnect) throw new Error('connect refused (test)');
    let free!: () => void;
    const mine = new Promise<void>((r) => { free = r; });
    const prev = tail;
    tail = prev.then(() => mine);
    await prev;
    const client: SqlClient = {
      async query(text, params) {
        if (opts.failOn?.test(text)) throw new Error('statement refused (test)');
        const r = await pg.query<Record<string, unknown>>(text, params);
        return { rows: r.rows };
      },
      release() { free(); },
    };
    return client;
  };
}

export function pgPoolConnect(url: string, max = 12): { connect: Connect; end: () => Promise<void> } {
  const pool = new Pool({ connectionString: url, max });
  return { connect: () => pool.connect() as unknown as Promise<SqlClient>, end: () => pool.end() };
}

export async function total(q: (t: string, p?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>, email: string): Promise<number> {
  const r = await q(`SELECT SUM(cost_usd) AS s FROM llm_usage_log WHERE user_email = $1`, [email]);
  return Math.round(Number(r.rows[0]?.s ?? 0) * 100000) / 100000;
}
