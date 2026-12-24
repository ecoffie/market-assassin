/**
 * SQL for scripts/report-retiring-model-usage.mts (read-only usage of retiring models in llm_usage_log). Pure, so the
 * query is tested against a real Postgres engine (PGlite) with synthetic rows, never only by inspection.
 */
import { SPEND_RESERVATION_TOOL } from './spend-hold-row';
export function retiringUsageQuery(opts: { days: number; models: string[] | null }): { params: unknown[]; grouped: string; total: string } {
  // A turn's spending hold (spend-reservation.ts) is not a model call: never counted as usage.
  const where = opts.models
    ? `created_at >= now() - make_interval(days => $1::int) AND tool <> '${SPEND_RESERVATION_TOOL}'
       AND (${opts.models.map((_, i) => `(model = $${i + 2} OR model LIKE $${i + 2} || '-20%')`).join(' OR ')})`
    : `created_at >= now() - make_interval(days => $1::int) AND tool <> '${SPEND_RESERVATION_TOOL}'`;
  const params: unknown[] = [opts.days, ...(opts.models ?? [])];
  const grouped = `SELECT tool, coalesce(job, '') AS job, coalesce(provider, '') AS provider, coalesce(model, '') AS model,
              count(*)::int AS calls,
              count(DISTINCT user_email)::int AS users,
              sum(prompt_tokens)::bigint AS prompt_tokens,
              sum(completion_tokens)::bigint AS completion_tokens,
              round(sum(cost_usd)::numeric, 2) AS cost_usd,
              min(created_at) AS first_seen, max(created_at) AS last_seen
         FROM llm_usage_log
        WHERE ${where}
        GROUP BY 1, 2, 3, 4
        ORDER BY calls DESC, tool, job, model`;
  const total = `SELECT count(*)::int AS calls, round(sum(cost_usd)::numeric, 2) AS cost_usd FROM llm_usage_log WHERE ${where}`;
  return { params, grouped, total };
}
