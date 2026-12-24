/**
 * Test support: the few supabase-js (PostgREST) calls that spend-reservation.ts makes, run on a real Postgres engine
 * (PGlite). Each call to `pgliteUsageDb(pg, delayMs)` is one "server instance": its own client over the same database,
 * with a small delay on every query so calls from different instances interleave the way network round trips do.
 */
// branch-tests-ok: test-only stand-in for supabase-js; every branch runs in spend-reservation.unit.test.ts
import type { PGlite } from '@electric-sql/pglite';

export const LLM_USAGE_LOG_DDL = `CREATE TABLE llm_usage_log (id BIGSERIAL PRIMARY KEY, user_email TEXT, tool TEXT NOT NULL, job TEXT, provider TEXT,
  model TEXT, prompt_tokens INTEGER DEFAULT 0, completion_tokens INTEGER DEFAULT 0, cost_usd NUMERIC(10,5) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now())`;

type Filter = { col: string; op: '=' | '<' | '>' | '>='; val: unknown };

export function pgliteUsageDb(pg: PGlite, opts: { delayMs?: number; failInsert?: boolean; failSelect?: boolean } = {}) {
  const wait = () => new Promise((r) => setTimeout(r, opts.delayMs ?? 1));
  return () => ({
    from(table: string) {
      if (table !== 'llm_usage_log') throw new Error(`unexpected table ${table}`);
      const q = {
        op: '' as 'insert' | 'update' | 'select' | '',
        values: {} as Record<string, unknown>,
        cols: '*',
        filters: [] as Filter[],
        orderCol: null as string | null,
        rangeFrom: 0,
        rangeTo: null as number | null,
        returning: null as string | null,
        single: false,
      };
      const run = async (): Promise<{ data: unknown; error: unknown }> => {
        await wait();
        const params: unknown[] = [];
        const where = q.filters.map((f) => { params.push(f.val); return `${f.col} ${f.op} $${params.length}`; }).join(' AND ');
        try {
          if (q.op === 'insert') {
            if (opts.failInsert) return { data: null, error: { message: 'insert refused (test)' } };
            const keys = Object.keys(q.values);
            const vals = keys.map((k) => q.values[k]);
            const sql = `INSERT INTO llm_usage_log (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})${q.returning ? ` RETURNING ${q.returning}` : ''}`;
            const r = await pg.query<Record<string, unknown>>(sql, vals);
            return { data: q.single ? r.rows[0] ?? null : r.rows, error: null };
          }
          if (q.op === 'update') {
            const keys = Object.keys(q.values);
            const set = keys.map((k, i) => `${k} = $${params.length + i + 1}`).join(', ');
            await pg.query(`UPDATE llm_usage_log SET ${set}${where ? ` WHERE ${where}` : ''}`, [...params, ...keys.map((k) => q.values[k])]);
            return { data: null, error: null };
          }
          if (opts.failSelect) return { data: null, error: { message: 'read refused (test)' } };
          const limit = q.rangeTo === null ? '' : ` LIMIT ${q.rangeTo - q.rangeFrom + 1} OFFSET ${q.rangeFrom}`;
          const r = await pg.query<Record<string, unknown>>(`SELECT ${q.cols} FROM llm_usage_log${where ? ` WHERE ${where}` : ''}${q.orderCol ? ` ORDER BY ${q.orderCol}` : ''}${limit}`, params);
          return { data: r.rows.map((row) => ({ ...row, created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at })), error: null };
        } catch (e) {
          return { data: null, error: { message: String(e) } };
        }
      };
      const b = {
        insert(v: Record<string, unknown>) { q.op = 'insert'; q.values = v; return b; },
        update(v: Record<string, unknown>) { q.op = 'update'; q.values = v; return b; },
        select(cols: string) { if (q.op === 'insert') q.returning = cols; else { q.op = 'select'; q.cols = cols; } return b; },
        single() { q.single = true; return b; },
        eq(col: string, val: unknown) { q.filters.push({ col, op: '=', val }); return b; },
        lt(col: string, val: unknown) { q.filters.push({ col, op: '<', val }); return b; },
        gt(col: string, val: unknown) { q.filters.push({ col, op: '>', val }); return b; },
        gte(col: string, val: unknown) { q.filters.push({ col, op: '>=', val }); return b; },
        order(col: string) { q.orderCol = col; return b; },
        range(from: number, to: number) { q.rangeFrom = from; q.rangeTo = to; return b; },
        then<T>(ok: (v: { data: unknown; error: unknown }) => T, bad?: (e: unknown) => T) { return run().then(ok, bad); },
      };
      return b;
    },
  });
}

export async function monthTotal(pg: PGlite, email: string): Promise<number> {
  const r = await pg.query<{ s: string | null }>(`SELECT SUM(cost_usd) AS s FROM llm_usage_log WHERE user_email = $1`, [email]);
  return Math.round(Number(r.rows[0]?.s ?? 0) * 100000) / 100000;
}
