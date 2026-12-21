-- Data coverage gap log v2 (cross-model plan review, docs/PLAN-data-coverage-loop.md §5b, 2026-12-12).
-- Requires 20261213_data_coverage_gaps.sql. ADDITIVE and idempotent; apply with --only, after the first file.
--
-- 1. The logger now also counts every served request (gap_kind = 'request', token = '*', reason = 'served') so
--    gap-rate has a denominator. Request rows are NOT demand: the backlog view excludes them.
-- 2. coverage_gap_rate: daily gap-rate per surface (gap hits / served requests), unresolved gaps only — a
--    disposition (publisher_without_forecasts) is honest but is not coverage, so it never lowers the rate.
--    It also carries the CUSTOMER OUTCOME: fill_rate = requests that returned >= 1 row ÷ requests whose row count is
--    known (request reason served_rows / served_empty; 'served' = count unknown, excluded from the fill-rate base).
--    unserved_demand_rate counts ALL gap hits (unresolved + dispositioned), so a disposition cannot move it.
--    Both RATES count affected REQUESTS, not tokens: the logger writes one gap_kind = 'request_gap' row per request
--    that hit a gap (reason 'any') and one per distinct gap reason it hit. A search naming two unresolved buyers is ONE
--    affected request (rate <= 1). The per-token *_gap_hits columns stay as demand volume; they are not rates.
-- 3. purge_coverage_gaps(): 90-day retention for gap rows (the daily census cron calls it).
-- 4. Both views are SECURITY INVOKER (Postgres 15+): a reader needs its OWN grant on data_coverage_gaps, so a view can
--    never widen access past the table's RLS and grants. service_role keeps its v1 SELECT/DELETE on the table;
--    PUBLIC, anon and authenticated hold nothing on either view or the purge function.

CREATE OR REPLACE VIEW coverage_gap_backlog WITH (security_invoker = true) AS
SELECT domain, gap_kind, token, reason,
       COUNT(DISTINCT day)                         AS days_seen_30d,
       SUM(hits)                                   AS hits_30d,
       ARRAY_AGG(DISTINCT surface ORDER BY surface) AS surfaces,
       MIN(first_seen)                             AS first_seen,
       MAX(last_seen)                              AS last_seen,
       COUNT(DISTINCT day) >= 3                    AS is_candidate
FROM data_coverage_gaps
WHERE day >= CURRENT_DATE - 30
  AND gap_kind NOT IN ('request', 'request_gap')
GROUP BY domain, gap_kind, token, reason;

CREATE OR REPLACE VIEW coverage_gap_rate WITH (security_invoker = true) AS
SELECT day, domain, surface,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request'), 0)                                   AS requests,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind NOT IN ('request', 'request_gap') AND reason = 'unresolved_publisher'), 0) AS unresolved_gap_hits,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind NOT IN ('request', 'request_gap') AND reason = 'publisher_without_forecasts'), 0) AS dispositioned_gap_hits,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request' AND reason = 'served_rows'), 0)  AS requests_with_rows,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request' AND reason = 'served_empty'), 0) AS requests_empty,
       -- NULL (unknown), never 0, when no request with a known row count was counted.
       CASE WHEN SUM(hits) FILTER (WHERE gap_kind = 'request' AND reason IN ('served_rows', 'served_empty')) > 0
            THEN ROUND(COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request' AND reason = 'served_rows'), 0)::numeric
                       / SUM(hits) FILTER (WHERE gap_kind = 'request' AND reason IN ('served_rows', 'served_empty')), 4)
       END                                                                                            AS fill_rate,
       CASE WHEN SUM(hits) FILTER (WHERE gap_kind = 'request') > 0
            THEN ROUND(COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request_gap' AND reason = 'any'), 0)::numeric
                       / SUM(hits) FILTER (WHERE gap_kind = 'request'), 4)
       END                                                                                            AS unserved_demand_rate,
       -- NULL (unknown), never 0, when no request was counted that day.
       CASE WHEN SUM(hits) FILTER (WHERE gap_kind = 'request') > 0
            THEN ROUND(COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request_gap' AND reason = 'unresolved_publisher'), 0)::numeric
                       / SUM(hits) FILTER (WHERE gap_kind = 'request'), 4)
       END                                                                                            AS unresolved_gap_rate,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request_gap' AND reason = 'any'), 0)                   AS requests_with_gap,
       COALESCE(SUM(hits) FILTER (WHERE gap_kind = 'request_gap' AND reason = 'unresolved_publisher'), 0)  AS requests_with_unresolved_gap
FROM data_coverage_gaps
GROUP BY day, domain, surface;

CREATE OR REPLACE FUNCTION purge_coverage_gaps(p_days INTEGER DEFAULT 90) RETURNS INTEGER
LANGUAGE sql
SET search_path = public, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.data_coverage_gaps WHERE day < (NOW() AT TIME ZONE 'UTC')::date - GREATEST(p_days, 30) RETURNING 1
  )
  SELECT COUNT(*)::int FROM gone;
$$;

REVOKE ALL ON coverage_gap_backlog, coverage_gap_rate FROM PUBLIC, anon, authenticated;
GRANT SELECT ON coverage_gap_backlog, coverage_gap_rate TO service_role;
REVOKE ALL ON FUNCTION purge_coverage_gaps(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT DELETE ON data_coverage_gaps TO service_role;
GRANT EXECUTE ON FUNCTION purge_coverage_gaps(INTEGER) TO service_role;
