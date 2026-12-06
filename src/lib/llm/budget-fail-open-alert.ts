/**
 * The LLM budget cap FAILS OPEN when a user's month spend cannot be read (usage-cost.ts isUserOverBudget): by policy
 * a telemetry read never downgrades a customer. A console.warn alone meant a cap that had silently stopped working
 * would go unnoticed (Reviewer A on #2975), so each fail-open is COUNTED and raises a rate-limited ops alert.
 *
 * Rate limit, two layers:
 *   - per instance: the shared dedupe store is consulted at most once per CHECK_EVERY_MS, so a burst of failing
 *     reads costs one store read, not one per chat turn;
 *   - shared: shouldSendAlert(key, fingerprint = UTC day) sends at most once per day while the problem persists
 *     (plus its 72h reminder rule), and the dedupe commit happens only after Slack accepts the post;
 *   - per-instance backstop: once an instance has posted today it never posts again today, even when the shared
 *     store is down (shouldSendAlert fails OPEN with 'no-store', which alone would allow a post every 10 minutes).
 * Never throws and never blocks the request: the caller fires it without awaiting.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sendOpsAlert } from '@/lib/ops-alert';
import { shouldSendAlert } from '@/lib/ops-alert-dedup';
import { after } from 'next/server';

export const BUDGET_FAIL_OPEN_ALERT_KEY = 'llm_budget_fail_open';
export const CHECK_EVERY_MS = 10 * 60_000;

/** Fail-opens seen by this instance since it started, and since its last alert attempt. */
const state = { total: 0, sinceAttempt: 0, lastCheckAt: 0, sentDay: null as string | null };

export function budgetFailOpenCounts(): { total: number; sinceAttempt: number } {
  return { total: state.total, sinceAttempt: state.sinceAttempt };
}

/** Test seam: reset the per-instance counters. */
export function resetBudgetFailOpenState(): void {
  state.total = 0; state.sinceAttempt = 0; state.lastCheckAt = 0; state.sentDay = null;
}

type Deps = {
  db?: () => SupabaseClient;
  send?: typeof sendOpsAlert;
  gate?: typeof shouldSendAlert;
  now?: () => number;
};

const defaultDb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!) as SupabaseClient;

/**
 * Count one fail-open and, at most once per CHECK_EVERY_MS per instance, try the daily-deduped ops alert.
 * Returns what happened, for tests and logs: 'counted' (throttled), 'suppressed' (already alerted today),
 * 'sent', or 'failed' (the post did not reach Slack; the next window retries).
 */
export async function noteBudgetFailOpen(deps: Deps = {}): Promise<'counted' | 'suppressed' | 'sent' | 'failed'> {
  state.total++; state.sinceAttempt++;
  const now = (deps.now ?? Date.now)();
  if (now - state.lastCheckAt < CHECK_EVERY_MS) return 'counted';
  state.lastCheckAt = now;
  const day = new Date(now).toISOString().slice(0, 10);
  // Backstop: this instance already posted today, so the shared store is not needed to know it (Reviewers A/B on #2976).
  if (state.sentDay === day) return 'suppressed';
  try {
    const db = (deps.db ?? defaultDb)();
    const gate = await (deps.gate ?? shouldSendAlert)(db, BUDGET_FAIL_OPEN_ALERT_KEY, day);
    if (!gate.send) return 'suppressed';
    const n = state.sinceAttempt;
    const delivery = await (deps.send ?? sendOpsAlert)({
      subject: 'LLM budget cap is failing open: month spend unreadable',
      html: [
        `<p>${n} chat request(s) on one server instance (${state.total} since it started) could not read the user's month spend from <code>llm_usage_log</code>, so the per-user budget cap was <b>not applied</b>.</p>`,
        '<p>Policy: an unreadable spend never downgrades a customer (fail-open), so users over the budget may still be on the expensive model until the read works again.</p>',
        '<p>Check: <code>llm_usage_log</code> reads (PostgREST errors or timeouts) in the Vercel logs, tagged <code>[llm-budget]</code>.</p>',
      ].join(''),
      dedupe: { key: BUDGET_FAIL_OPEN_ALERT_KEY, fingerprint: day },
    });
    if (!delivery.ok) {
      console.error(`[llm-budget] fail-open alert not delivered: ${delivery.error ?? 'unknown error'}`);
      return 'failed';
    }
    state.sinceAttempt = 0;
    state.sentDay = day;
    return 'sent';
  } catch (e) {
    console.error('[llm-budget] fail-open alert threw:', (e as Error).message);
    return 'failed';
  }
}

/**
 * Schedule noteBudgetFailOpen to run after the response is sent, with Next's after(), so a serverless platform keeps
 * the function alive for it instead of freezing a detached promise. Outside a request scope (scripts, tests) after()
 * throws, and it then runs as a plain detached promise. Never throws.
 */
export function scheduleBudgetFailOpenAlert(schedule: (fn: () => Promise<unknown>) => void = after): void {
  try {
    schedule(() => noteBudgetFailOpen());
  } catch {
    void noteBudgetFailOpen().catch(() => undefined);
  }
}

