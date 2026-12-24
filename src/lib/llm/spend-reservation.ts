/**
 * Reserve a turn's cost against the monthly ceiling BEFORE the model is called (Eric, 2026-12-24: two questions sent at
 * once both got Opus, and ten at once took an account from $14.70 to $19.70, because cost is logged only after the
 * answer).
 *
 * The reservation is a row in llm_usage_log, the same table the month spend is summed from, so every server instance
 * sees it: no new table, column or setting.
 *   - tool = 'spend_reservation', cost_usd = the turn's estimate, written first;
 *   - then the month's rows are read in id order. The spend that came BEFORE this turn is every logged cost plus every
 *     live reservation with a smaller id. At or past the ceiling, the turn is over and its own reservation is released
 *     at once. Two turns racing each other are ordered by their ids: the first one to write runs, the second sees it.
 *   - when the turn ends (answered, failed, cut off), release() sets the reservation's cost to 0, so what stays in the
 *     month is the cost actually logged for the turn's calls, never the estimate;
 *   - a reservation nobody released (the instance died) stops counting after RESERVATION_TTL_MS, and the next
 *     reservation for that account sets it to 0, so money is never held for good.
 * If the reservation cannot be written, or the month cannot be read in full below the ceiling, the turn is UNKNOWN:
 * the caller gives it the cheaper model, exactly like an unreadable spend (spend-ceiling.ts). Never a refusal.
 *
 * Known limit: the order comes from the id sequence. Two inserts whose ids are handed out in one order but committed in
 * the other, within the same few milliseconds, can both see the other as later and both run. A strict order needs a
 * lock in the database (a function, so a migration), which has not been approved.
 */
import { createClient } from '@supabase/supabase-js';

export const RESERVATION_TOOL = 'spend_reservation';
/** Longer than any turn can run (the route's maxDuration is 300 s). */
export const RESERVATION_TTL_MS = 10 * 60_000;
/** What one turn is held at before it runs. Measured 2026-12-24: Opus standard $0.23-$0.58 a question; research ~$1.2. */
export const RESERVE_USD = { standard: 0.6, research: 1.5 } as const;

const PAGE_ROWS = 1000;
const MAX_PAGES = 50;

type Row = { id: number | string; tool: string | null; cost_usd: number | string | null; created_at: string | null };
// The chain of PostgREST calls used here (supabase-js), kept loose so a test can stand in a real Postgres engine.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = () => any;

let client: ReturnType<typeof createClient> | null = null;
function sb() {
  if (!client) client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  return client;
}

export type ReservationState = 'under' | 'over' | 'unknown';
export interface SpendReservation {
  state: ReservationState;
  /** Spend that came before this turn, as read (a lower bound when state is unknown). */
  usdBefore: number | null;
  /** Ends the hold. Safe to call more than once and never throws. */
  release: () => Promise<void>;
}

const noop = async () => {};

export async function reserveMonthSpend(userEmail: string, opts: {
  estimateUsd: number;
  ceilingUsd: number;
  job?: string;
  db?: Db;
  now?: () => number;
}): Promise<SpendReservation> {
  const db = opts.db ?? sb;
  const now = (opts.now ?? Date.now)();
  const d = new Date(now);
  const monthStart = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const liveSince = new Date(now - RESERVATION_TTL_MS).toISOString();

  // Old holds of this account that were never released stop being held (best effort; they already stopped counting).
  try {
    await db().from('llm_usage_log').update({ cost_usd: 0 })
      .eq('user_email', userEmail).eq('tool', RESERVATION_TOOL).lt('created_at', liveSince).gt('cost_usd', 0);
  } catch { /* the TTL rule below still ignores them */ }

  let myId: number;
  try {
    const { data, error } = await db().from('llm_usage_log')
      .insert({ user_email: userEmail, tool: RESERVATION_TOOL, job: opts.job ?? null, cost_usd: opts.estimateUsd })
      .select('id').single();
    myId = Number(data?.id);
    if (error || !Number.isFinite(myId)) return { state: 'unknown', usdBefore: null, release: noop };
  } catch {
    return { state: 'unknown', usdBefore: null, release: noop };
  }

  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try { await db().from('llm_usage_log').update({ cost_usd: 0 }).eq('id', myId).eq('tool', RESERVATION_TOOL); } catch { /* expires on its own */ }
  };

  let before = 0;
  let complete = false;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE_ROWS;
      const { data, error } = await db().from('llm_usage_log')
        .select('id,tool,cost_usd,created_at')
        .eq('user_email', userEmail)
        .gte('created_at', monthStart)
        .order('id', { ascending: true })
        .range(from, from + PAGE_ROWS - 1);
      if (error) break;
      const rows = (data || []) as Row[];
      for (const r of rows) before += countsBefore(r, myId, liveSince);
      if (rows.length < PAGE_ROWS) { complete = true; break; }
    }
  } catch { complete = false; }

  // What was read is a lower bound: past the ceiling is over, read in full or not.
  if (before >= opts.ceilingUsd) { await release(); return { state: 'over', usdBefore: before, release: noop }; }
  if (!complete) { await release(); return { state: 'unknown', usdBefore: before, release: noop }; }
  return { state: 'under', usdBefore: before, release };
}

/** What one row adds to the spend that came before reservation `myId`. A NULL cost is unpriced and adds nothing. */
export function countsBefore(r: Row, myId: number, liveSince: string): number {
  const cost = Number(r.cost_usd) || 0; // zero-ok: a NULL cost is unpriced (unknown) and adds nothing to a sum
  if (r.tool !== RESERVATION_TOOL) return cost;
  if (Number(r.id) >= myId) return 0; // this turn's own hold, and holds written after it
  if (!r.created_at || new Date(r.created_at).toISOString() < liveSince) return 0; // expired hold
  return cost;
}
