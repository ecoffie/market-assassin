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
