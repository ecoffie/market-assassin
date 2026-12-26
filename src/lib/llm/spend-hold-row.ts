/**
 * The spending hold row a turn writes in llm_usage_log before it runs (spend-reservation.ts). It is an estimate held
 * against the month, not an LLM call: cost monitors and dashboards leave it out, and the month sum counts it only
 * while it is live. Dependency-free so pure modules (spend-alert, spend-watch) can import it.
 */
export const SPEND_RESERVATION_TOOL = 'spend_reservation';
/**
 * A hold stops counting this long after it was written. It must outlive the longest turn the chat route allows
 * (maxDuration 800 s, which a research-mode turn can reach: deadline 720 s, watchdog 780 s) plus the time its costs
 * take to save, because research costs are saved only when its loop ends. Tested in spend-reservation.unit.test.ts.
 */
export const SPEND_RESERVATION_TTL_MS = 15 * 60_000;
/** True for a spending hold row (not an LLM call). */
export const isSpendHold = (r: { tool?: string | null }): boolean => r.tool === SPEND_RESERVATION_TOOL;
