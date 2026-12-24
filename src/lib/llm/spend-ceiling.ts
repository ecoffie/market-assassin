/**
 * Monthly spending ceiling per account, across both chats (Eric, 2026-12-24: one automated account must not run up
 * Opus cost far past its $149 subscription).
 *
 * One read of the account's month spend (llm_usage_log, the same rows the cost dashboard sums) decides, before the
 * route picks research mode, the intelligence gate or a Claude standard turn:
 *   - under the ceiling: the turn runs as configured;
 *   - over it, or the spend cannot be read in full: the turn skips every Claude path and answers on the cheaper model
 *     (the budget-downgrade slot), and the answer opens with one plain line (ceilingNotice). An unreadable spend is
 *     UNKNOWN, never zero: it gets the cheaper model, never unlimited Opus, and still raises the counted ops alert.
 *   - staff and the internal team are exempt, as for the old budget check.
 * The amount is USER_MONTHLY_LLM_BUDGET_USD (usage-cost.ts). Customers are never refused an answer.
 */
import { getStaffRole, INTERNAL_TEAM_EMAILS } from '@/lib/access/staff-role';
import { readMonthSpend, USER_MONTHLY_LLM_BUDGET_USD } from './usage-cost';
import { scheduleBudgetFailOpenAlert } from './budget-fail-open-alert';
import { reserveMonthSpend, RESERVE_USD } from './spend-reservation';

export type SpendCeilingState = 'exempt' | 'under' | 'over' | 'unknown';

type Deps = {
  read?: typeof readMonthSpend;
  ceilingUsd?: number;
  alert?: () => void;
};

export async function spendCeilingState(userEmail: string | null | undefined, deps: Deps = {}): Promise<SpendCeilingState> {
  if (!userEmail) return 'unknown';
  const e = userEmail.trim().toLowerCase();
  if (getStaffRole(e) !== 'none' || INTERNAL_TEAM_EMAILS.has(e)) return 'exempt';
  const ceiling = deps.ceilingUsd ?? USER_MONTHLY_LLM_BUDGET_USD;
  const { usd, complete } = await (deps.read ?? readMonthSpend)(userEmail);
  // What was read is a lower bound: past the ceiling is over, read in full or not.
  if (usd >= ceiling) return 'over';
  if (!complete) {
    console.warn('[llm-budget] month spend unreadable; turn moved to the cheaper model');
    (deps.alert ?? scheduleBudgetFailOpenAlert)();
    return 'unknown';
  }
  return 'under';
}

export interface CeilingDecision {
  state: SpendCeilingState;
  /** Ends this turn's hold on the month (spend-reservation.ts). Call once the turn is over; never throws. */
  release: () => Promise<void>;
}

type ReserveDeps = {
  reserve?: typeof reserveMonthSpend;
  ceilingUsd?: number;
  alert?: () => void;
};

/**
 * The ceiling decision for a turn that may use Claude, with the turn's cost HELD before the model is called, so two
 * questions sent at once cannot both pass on the same remaining money (spend-reservation.ts). Same answers as
 * spendCeilingState: exempt, under, over, or unknown (cheaper model, and the counted ops alert).
 */
export async function reserveSpendCeiling(userEmail: string | null | undefined, kind: keyof typeof RESERVE_USD, deps: ReserveDeps = {}): Promise<CeilingDecision> {
  const none = async () => {};
  if (!userEmail?.trim()) return { state: 'unknown', release: none };
  const e = userEmail.trim().toLowerCase();
  if (getStaffRole(e) !== 'none' || INTERNAL_TEAM_EMAILS.has(e)) return { state: 'exempt', release: none };
  const r = await (deps.reserve ?? reserveMonthSpend)(userEmail, {
    estimateUsd: RESERVE_USD[kind],
    ceilingUsd: deps.ceilingUsd ?? USER_MONTHLY_LLM_BUDGET_USD,
    job: kind,
  });
  if (r.state === 'unknown') {
    console.warn('[llm-budget] month spend or reservation unreadable; turn moved to the cheaper model');
    (deps.alert ?? scheduleBudgetFailOpenAlert)();
  }
  return { state: r.state, release: r.release };
}

/** How long the end of a turn waits for its cost rows to land before it gives up and leaves the hold to expire. */
export const COST_SAVE_WAIT_MS = 10_000;

/**
 * The real-cost rows one turn writes (recordLlmUsage), tracked so the turn's hold is released only AFTER they are
 * saved: releasing first let the month dip by the estimate while a row was still on its way (the gap listed on #3666).
 */
export function createTurnCosts() {
  const saves: Array<Promise<boolean>> = [];
  return {
    /** Tracks one recordLlmUsage(...) save; never throws, never blocks the turn. */
    track(save: Promise<boolean>): void {
      saves.push(Promise.resolve(save).catch(() => false)); // trap-ok: false = NOT saved, which keeps the hold (never read as zero)
    },
    /** True only when every save tracked so far landed within `waitMs`. */
    async allSaved(waitMs = COST_SAVE_WAIT_MS): Promise<boolean> {
      if (!saves.length) return true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), waitMs); });
      const all = Promise.all(saves).then((oks) => oks.every(Boolean));
      try { return await Promise.race([all, timeout]); } finally { clearTimeout(timer); }
    },
  };
}
export type TurnCosts = ReturnType<typeof createTurnCosts>;

/**
 * Ends a turn's hold once its cost rows are saved. A row that failed or did not land in time keeps the hold, which
 * stops counting after spend-reservation.ts RESERVATION_TTL_MS (10 minutes): the month never drops below what was
 * spent while the turn's own rows are missing. Never throws.
 */
export async function endTurnHold(decision: CeilingDecision | null, costs: TurnCosts, waitMs = COST_SAVE_WAIT_MS): Promise<void> {
  if (!decision) return;
  const saved = await costs.allSaved(waitMs).catch(() => false); // trap-ok: a failed wait keeps the hold, the safe side
  if (!saved) {
    console.warn('[llm-budget] a turn cost was not saved; its hold stays until it expires');
    return;
  }
  await decision.release().catch(() => {});
}

/** True when the turn must skip Claude (research mode, the intelligence gate, a Claude standard turn). */
export const pastCeiling = (s: SpendCeilingState | null): boolean => s === 'over' || s === 'unknown';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The plain line that opens an answer moved to the cheaper model; null when the turn was not moved. */
export function ceilingNotice(s: SpendCeilingState | null, now: Date = new Date()): string | null {
  if (s === 'over') {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return `You've reached this month's limit for in-depth answers, so this answer uses Mindy's standard model. The limit resets on ${MONTHS[next.getUTCMonth()]} 1.`;
  }
  if (s === 'unknown') return "Mindy couldn't check this month's usage just now, so this answer uses Mindy's standard model.";
  return null;
}
