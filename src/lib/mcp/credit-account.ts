/**
 * The credit account a person ACTUALLY spends from — personal balance or a Team pool.
 *
 * WHY THIS EXISTS (2026-11-30): a Team-seat subscriber's MCP calls bill their organization's
 * POOL (resolvePayer → `pool`, src/lib/mcp/payer.ts), and nothing ever falls back to their
 * personal balance. But every balance surface (the app's Credits & usage console via
 * /api/mcp/account, the MCP `get_balance` tool, the nav chip) read `getBalance(email)` — the
 * PERSONAL balance only. So a funded team showed "0 credits remaining" while its pool held the
 * whole monthly allowance: real credits, invisible.
 *
 * This is the ONE place that answers "what can this person spend right now?" for every
 * surface (app + MCP), so they cannot drift again.
 *
 * Display only. Charging still goes through resolvePayer + debitResolvedPayer in metered.ts.
 * Unknown is never zero: a pool read that fails is `null`, not 0.
 */
import { getReadClient } from '@/lib/supabase/server-clients';
import { getBalance } from './credits';
import { resolvePayer, type PayerOutcome, type PayerResolution } from './payer';
import { poolReplenishKey } from './team-pools';
import { currentAndPreviousMonth } from './recurring-credit-status';

export interface TeamPoolView {
  poolId: string;
  orgId: string;
  orgName: string;
  /** Current pool balance; null = could not be read (never rendered as 0). */
  balance: number | null;
  /** The org's configured monthly allowance (before any promo multiplier). */
  monthlyCredits: number | null;
  seatLimit: number | null;
}

export interface CreditAccount {
  /** Personal balance; null = the read failed (never rendered as 0). */
  personalBalance: number | null;
  /** Who the next metered call would bill. Non-chargeable outcomes charge nothing. */
  payer: PayerOutcome;
  pool: TeamPoolView | null;
  /**
   * What the next metered call can spend: the pool balance for a pooled member, the personal
   * balance otherwise. null = it cannot be established (pool unreadable, or the payer itself
   * is unresolved — those calls are refused and charge nothing).
   */
  spendable: number | null;
}

/** Pure: which balance is spendable, given the resolved payer. No cross-payer fallback. */
export function spendableBalance(
  personalBalance: number | null,
  payer: PayerOutcome,
  poolBalance: number | null,
): number | null {
  if (payer === 'personal') return personalBalance;
  if (payer === 'pool') return poolBalance;
  return null;
}

/** Read one pool's balance and its org's seat + allowance configuration. Throws on a read error. */
export async function readTeamPool(resolution: PayerResolution): Promise<TeamPoolView | null> {
  if (resolution.kind !== 'pool' || !resolution.poolId || !resolution.orgId) return null;
  const db = getReadClient();
  const [poolRes, orgRes] = await Promise.all([
    db.from('mcp_credit_pool').select('balance').eq('pool_id', resolution.poolId).maybeSingle(),
    db.from('organizations').select('name, seat_limit, pool_monthly_credits').eq('id', resolution.orgId).maybeSingle(),
  ]);
  if (poolRes.error) throw new Error(`credit-account: pool read failed: ${poolRes.error.message}`);
  if (orgRes.error) throw new Error(`credit-account: org read failed: ${orgRes.error.message}`);
  const org = orgRes.data as { name?: string | null; seat_limit?: number | null; pool_monthly_credits?: number | null } | null;
  const bal = (poolRes.data as { balance?: number | string | null } | null)?.balance;
  return {
    poolId: resolution.poolId,
    orgId: resolution.orgId,
    orgName: org?.name ?? resolution.orgName ?? '',
    balance: bal == null ? null : Number(bal),
    monthlyCredits: typeof org?.pool_monthly_credits === 'number' ? org.pool_monthly_credits : null,
    seatLimit: typeof org?.seat_limit === 'number' ? org.seat_limit : null,
  };
}

/**
 * Personal balance + resolved payer + (for a pooled member) the pool. Never throws: a failed
 * payer or pool read degrades to `spendable: null` with the personal balance intact, and a
 * failed personal balance read (getBalance throws on a read error, #1975) is `personalBalance:
 * null`, never 0.
 */
export async function creditAccountFor(email: string): Promise<CreditAccount> {
  const e = (email || '').trim().toLowerCase();
  const [personalBalance, payerRes] = await Promise.all([
    getBalance(e).catch((err): number | null => {
      console.error('[mcp:credit-account] balance read failed:', err);
      return null;
    }),
    resolvePayer(e).catch((err): PayerResolution => {
      console.error('[mcp:credit-account] payer lookup failed:', err);
      return { kind: 'unavailable', reason: 'payer_lookup_threw' };
    }),
  ]);
  let pool: TeamPoolView | null = null;
  if (payerRes.kind === 'pool') {
    try {
      pool = await readTeamPool(payerRes);
    } catch (err) {
      console.error('[mcp:credit-account] pool read failed:', err);
      pool = {
        poolId: payerRes.poolId!, orgId: payerRes.orgId!, orgName: payerRes.orgName ?? '',
        balance: null, monthlyCredits: null, seatLimit: null,
      };
    }
  }
  return {
    personalBalance,
    payer: payerRes.kind,
    pool,
    spendable: spendableBalance(personalBalance, payerRes.kind, pool?.balance ?? null),
  };
}

/**
 * This month's pool allowance as the grant paths actually CLAIMED it (mcp_replenish_pool keys
 * `pool:<org>:<YYYY-MM>:c<ceiling>`), so a Mindy Day doubled month reads as its real amount.
 * Falls back to the previous month (the 1st, before the daily run). null = no claim found or
 * the read failed — the caller then shows the configured allowance, never 0.
 */
export async function poolMonthlyClaim(orgId: string, now: Date = new Date()): Promise<number | null> {
  try {
    for (const month of currentAndPreviousMonth(now)) {
      const prefix = poolReplenishKey(orgId, month);
      const { data, error } = await getReadClient()
        .from('mcp_pool_credit_grants')
        .select('idempotency_key')
        .like('idempotency_key', `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}:c%`)
        .limit(50);
      if (error) throw new Error(error.message);
      const ceilings = (data ?? [])
        .map((r) => Number(String((r as { idempotency_key: string }).idempotency_key).slice(prefix.length + 2)))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (ceilings.length) return Math.max(...ceilings);
    }
    return null;
  } catch (err) {
    console.error('[mcp:credit-account] pool claim lookup failed:', err);
    return null;
  }
}

export interface TeamPoolSummary {
  orgName: string;
  seats: number | null;
  /** Configured monthly allowance (before any promo multiplier). */
  monthlyCredits: number | null;
  /** This month's allowance as granted (claim ceiling); null = not granted yet / unknown. */
  thisMonthCredits: number | null;
  /** Pool balance; null = unknown, never 0. */
  balance: number | null;
}

/** The Team pool this person's calls bill, for the plan card. null = no pool (or not established). */
export async function teamPoolSummaryFor(email: string, now: Date = new Date()): Promise<TeamPoolSummary | null> {
  try {
    const account = await creditAccountFor(email);
    if (!account.pool) return null;
    return {
      orgName: account.pool.orgName,
      seats: account.pool.seatLimit,
      monthlyCredits: account.pool.monthlyCredits,
      thisMonthCredits: await poolMonthlyClaim(account.pool.orgId, now),
      balance: account.pool.balance,
    };
  } catch (err) {
    console.error('[mcp:credit-account] team pool summary failed:', err);
    return null;
  }
}
