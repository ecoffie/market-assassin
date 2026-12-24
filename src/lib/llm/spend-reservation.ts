/**
 * Reserve a turn's cost against the monthly ceiling BEFORE the model is called (Eric, 2026-12-24: two questions sent at
 * once both got Opus, and ten at once took an account from $14.70 to $19.70, because cost is logged only after the
 * answer). Eric, 13:20Z: lock it inside the transaction that writes the hold, no migration.
 *
 * One short transaction on a direct Postgres connection (the Supabase transaction pooler, the same route the recompete
 * map uses, `DATABASE_URL`), never spanning the model call:
 *   BEGIN; lock_timeout 2 s;
 *   pg_advisory_xact_lock(<this account>)   -- a lock on the account, so it also works with no usage row this month;
 *   zero this account's expired holds;
 *   sum the month: every logged cost + every live hold;
 *   at or past the ceiling -> COMMIT, over (nothing written);
 *   else INSERT the hold (llm_usage_log, tool 'spend_reservation', cost = estimate) -> COMMIT, under.
 * The lock is released at COMMIT, so the next question from the same account waits only for that short transaction
 * and then sees the hold. Other accounts never wait.
 *
 * When the turn ends (answered, failed, cut off), release() sets the hold's cost to 0, so what stays in the month is the
 * cost actually logged for the turn's calls, never the estimate. A hold nobody released (the instance died) stops
 * counting after RESERVATION_TTL_MS and the next reservation for that account sets it to 0.
 *
 * Anything that stops the transaction (no pooler URL, no free connection, connect timeout, lock wait past 2 s, a
 * statement error) makes the turn UNKNOWN: the caller gives it the cheaper model, the notice and the ops alert, exactly
 * like an unreadable spend (spend-ceiling.ts). Never a refusal, never an unlocked fallback.
 *
 * No new table, column, function, migration or setting: llm_usage_log, DATABASE_URL and pg_advisory_xact_lock exist.
 */
import { Pool } from 'pg';
import { computeOnceDbUrl } from '@/lib/recompete/compute-once-pg';
import { SPEND_RESERVATION_TOOL, SPEND_RESERVATION_TTL_MS } from './spend-hold-row';

export const RESERVATION_TOOL = SPEND_RESERVATION_TOOL;
/** Longer than any turn can run, with its costs saved (spend-hold-row.ts). */
export const RESERVATION_TTL_MS = SPEND_RESERVATION_TTL_MS;
/** What one turn is held at before it runs. Measured 2026-12-24: Opus standard $0.23-$0.58 a question; research ~$1.2. */
export const RESERVE_USD = { standard: 0.6, research: 1.5 } as const;
/** How long a question waits for another question from the SAME account to finish writing its hold. */
export const LOCK_TIMEOUT_MS = 2_000;

/** The slice of a pg client this module uses. */
export interface SqlClient {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: (err?: Error) => void;
}
export type Connect = () => Promise<SqlClient>;

let pool: Pool | null = null;
/** The transaction pooler only (computeOnceDbUrl refuses any other host), from DATABASE_URL. */
export function spendLockDbUrl(env: Record<string, string | undefined> = process.env): string | null {
  let raw = env.DATABASE_URL;
  // A URL with no port means Postgres's default 5432 (the session pooler): make it explicit so computeOnceDbUrl
  // moves it to the transaction pooler (6543), where the transaction-scoped lock belongs.
  try { if (raw) { const u = new URL(raw); if (!u.port) { u.port = '5432'; raw = u.toString(); } } } catch { /* computeOnceDbUrl refuses it */ }
  return computeOnceDbUrl({ DATABASE_URL: raw });
}
const defaultConnect: Connect = async () => {
  if (!pool) {
    const url = spendLockDbUrl();
    if (!url) throw new Error('spend-reservation: no Supabase pooler URL configured');
    pool = new Pool({
      connectionString: url,
      // Unset: 6 per instance. A question waiting up to LOCK_TIMEOUT_MS on its own account's lock holds a connection,
      // so a small pool let two waits from one account starve every other account on the instance (Reviewer B).
      max: Math.max(1, Number(process.env.SPEND_LOCK_POOL_MAX) || 6),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 2_000,
      ssl: { rejectUnauthorized: false },
      application_name: 'spend-reservation',
    });
    pool.on('error', (e) => console.error('[spend-reservation] idle client error:', e.message));
  }
  return pool.connect();
};

export type ReservationState = 'under' | 'over' | 'unknown';
export interface SpendReservation {
  state: ReservationState;
  /** Spend that came before this turn, as read inside the lock (null when it could not be read). */
  usdBefore: number | null;
  /** Ends the hold. Safe to call more than once and never throws. */
  release: () => Promise<void>;
}

const noop = async () => {};

export async function reserveMonthSpend(userEmail: string, opts: {
  estimateUsd: number;
  ceilingUsd: number;
  job?: string;
  connect?: Connect;
  now?: () => number;
  /** Tests only: false runs the same transaction without the account lock (the race the lock closes). */
  lock?: boolean;
  lockTimeoutMs?: number;
  /** Tests only: runs after the month is summed and before COMMIT, to force two transactions to overlap. */
  beforeCommit?: (phase: { state: 'under' | 'over' }) => Promise<void>;
}): Promise<SpendReservation> {
  const connect = opts.connect ?? defaultConnect;
  // One spelling for the lock, the month's rows and the hold: the route's address is already lower-case (api-auth.ts),
  // so this changes nothing there, and a caller that passes another spelling can never miss the account's rows.
  const email = userEmail.trim().toLowerCase();
  const now = (opts.now ?? Date.now)();
  const d = new Date(now);
  const monthStart = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01T00:00:00.000Z`;
  const liveSince = new Date(now - RESERVATION_TTL_MS).toISOString();
  const lockTimeout = Math.max(100, Math.floor(opts.lockTimeoutMs ?? LOCK_TIMEOUT_MS));

  let client: SqlClient;
  try { client = await connect(); } catch { return { state: 'unknown', usdBefore: null, release: noop }; }

  let myId: number | null = null;
  let before: number | null = null;
  let state: ReservationState = 'unknown';
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lock_timeout = '${lockTimeout}ms'`);
    await client.query(`SET LOCAL statement_timeout = '${lockTimeout + 3000}ms'`);
    // One account is one lock however its address was typed (normalized above).
    if (opts.lock !== false) await client.query(`SELECT pg_advisory_xact_lock(hashtext('llm_spend:' || $1))`, [email]);
    await client.query(
      `UPDATE llm_usage_log SET cost_usd = 0 WHERE user_email = $1 AND tool = $2 AND created_at >= $4 AND created_at < $3 AND cost_usd > 0`,
      [email, RESERVATION_TOOL, liveSince, monthStart],
    );
    const sum = await client.query(
      `SELECT COALESCE(SUM(CASE WHEN tool <> $2 THEN cost_usd WHEN created_at >= $4 THEN cost_usd ELSE 0 END), 0) AS usd
         FROM llm_usage_log WHERE user_email = $1 AND created_at >= $3`,
      [email, RESERVATION_TOOL, monthStart, liveSince],
    );
    before = Number(sum.rows[0]?.usd);
    if (!Number.isFinite(before)) throw new Error('month spend unreadable');
    if (before >= opts.ceilingUsd) {
      state = 'over';
    } else {
      const ins = await client.query(
        `INSERT INTO llm_usage_log (user_email, tool, job, cost_usd) VALUES ($1, $2, $3, $4) RETURNING id`,
        [email, RESERVATION_TOOL, opts.job ?? null, opts.estimateUsd],
      );
      myId = Number(ins.rows[0]?.id);
      if (!Number.isFinite(myId)) throw new Error('hold not written');
      state = 'under';
    }
    if (opts.beforeCommit) await opts.beforeCommit({ state });
    await client.query('COMMIT');
    client.release();
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* the connection is discarded below */ }
    client.release(e instanceof Error ? e : new Error(String(e)));
    return { state: 'unknown', usdBefore: before, release: noop };
  }

  if (state !== 'under' || myId === null) return { state, usdBefore: before, release: noop };
  const id = myId;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      const c = await connect();
      try {
        // Bounded like the hold itself: a blocked update must never pin a pool connection or stall the turn's end.
        await c.query('BEGIN');
        await c.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);
        await c.query(`SET LOCAL statement_timeout = '${LOCK_TIMEOUT_MS + 1000}ms'`);
        await c.query(`UPDATE llm_usage_log SET cost_usd = 0 WHERE id = $1 AND tool = $2`, [id, RESERVATION_TOOL]);
        await c.query('COMMIT');
        c.release();
      } catch (e) {
        try { await c.query('ROLLBACK'); } catch { /* the connection is discarded below */ }
        c.release(e instanceof Error ? e : new Error(String(e)));
      }
    } catch { /* the hold expires on its own after RESERVATION_TTL_MS */ }
  };
  return { state, usdBefore: before, release };
}
