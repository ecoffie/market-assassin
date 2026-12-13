-- Ask Mindy agent harness: post-launch check (READ-ONLY). Runbook: docs/runbooks/ask-mindy-harness-rollout.md
--
-- SELECT statements only. Run against production only with Eric's go-ahead (CLAUDE.md: no production database reads
-- without it), e.g. pasted into the Supabase SQL editor. It reads assistant turns in mindy_chat_messages (trace jsonb,
-- latency_ms) and research-mode cost rows in llm_usage_log. No customer text is selected: only counts, rates, costs
-- and times. Change the window in the `params` CTE of each query (default: the last 7 days).
--
-- Arm of a research turn:
--   harness = the trace carries a `harness` block (written before the loop since #3353 @ d37381b85, so errored turns
--             carry it too), or the answering model is the harness model (covers turns logged before that commit);
--   opus    = every other research-mode turn.
-- Set `harness_model` below to the value of ASK_MINDY_HARNESS_MODEL in production (e.g. claude-haiku-5-5). If the
-- harness runs on the research model itself (variable unset), only the `harness` block tells the arms apart.

-- ── 1. Daily turns, outcomes and time per answer, by arm ─────────────────────────────────────────────────────────
WITH params AS (SELECT now() - interval '7 days' AS since, 'claude-haiku-5-5'::text AS harness_model),
turns AS (
  SELECT
    date_trunc('day', m.created_at)::date AS day,
    CASE WHEN m.trace ? 'harness' OR m.trace->>'model' = p.harness_model THEN 'harness' ELSE 'opus' END AS arm,
    m.trace,
    m.latency_ms,
    m.content = 'This research is taking longer than I can wait, so I stopped before writing a recommendation. That says nothing about the market or the company. Please ask again, or narrow the question.' AS no_answer
  FROM mindy_chat_messages m, params p
  WHERE m.role = 'assistant' AND m.created_at >= p.since AND m.trace->>'engine' = 'research_mode'
)
SELECT
  day, arm,
  count(*)                                                                         AS turns,
  count(*) FILTER (WHERE trace->>'stop' = 'error')                                  AS errors,
  round(100.0 * count(*) FILTER (WHERE trace->>'stop' = 'error') / count(*), 1)     AS error_pct,
  count(*) FILTER (WHERE no_answer)                                                 AS no_answer,
  round(100.0 * count(*) FILTER (WHERE no_answer) / count(*), 1)                    AS no_answer_pct,
  count(*) FILTER (WHERE trace->>'stop' IN ('max_steps', 'max_calls', 'deadline', 'cut_off'))  AS forced_final,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) / 1000.0)::numeric, 1) AS seconds_median,
  round((percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms) / 1000.0)::numeric, 1) AS seconds_p90,
  round(avg((trace->>'call_count')::int), 1)                                        AS tool_calls_avg
FROM turns
GROUP BY day, arm
ORDER BY day DESC, arm;

-- ── 2. Harness gate behaviour per day: extra research passes, final-step notes, name/figure check ───────────────
--   extra_pass   = the gate sent the model back for missing evidence at least once (log action 'continue')
--   claim_fix    = the gate's claim check found an unsupported name or figure and asked for a rewrite
--   residual     = the ACCEPTED answer still had an unsupported name or figure (what customers may have read)
--   figure_rewrite / claim_rewrite = the route's own post-checks revised the answer after the loop
WITH params AS (SELECT now() - interval '7 days' AS since),
h AS (
  SELECT date_trunc('day', m.created_at)::date AS day, m.trace
  FROM mindy_chat_messages m, params p
  WHERE m.role = 'assistant' AND m.created_at >= p.since AND m.trace->>'engine' = 'research_mode' AND m.trace ? 'harness'
)
SELECT
  day,
  count(*)                                                                                   AS harness_turns,
  count(*) FILTER (WHERE (trace->'harness'->>'continuations')::int > 0)                       AS extra_pass,
  round(100.0 * count(*) FILTER (WHERE (trace->'harness'->>'continuations')::int > 0) / count(*), 1) AS extra_pass_pct,
  count(*) FILTER (WHERE trace->'harness'->'log' @> '[{"action":"final_step"}]')              AS final_step_note,
  count(*) FILTER (WHERE trace->'harness'->'log' @> '[{"action":"claim_fix"}]')               AS claim_fix,
  round(100.0 * count(*) FILTER (WHERE trace->'harness'->'log' @> '[{"action":"claim_fix"}]') / count(*), 1) AS claim_fix_pct,
  count(*) FILTER (WHERE jsonb_array_length(coalesce(trace->'harness'->'residual', '[]'::jsonb)) > 0) AS residual,
  round(100.0 * count(*) FILTER (WHERE jsonb_array_length(coalesce(trace->'harness'->'residual', '[]'::jsonb)) > 0) / count(*), 1) AS residual_pct,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(trace->'harness'->'residual', '[]'::jsonb)) v WHERE v LIKE 'name not in the tool results:%')) AS residual_name,
  count(*) FILTER (WHERE (trace->'figure_check'->>'revised')::boolean)                        AS figure_rewrite,
  count(*) FILTER (WHERE (trace->'claim_check'->>'revised')::boolean)                         AS claim_rewrite
FROM h
GROUP BY day
ORDER BY day DESC;

-- ── 3. Question types the harness saw (its requirement template) ────────────────────────────────────────────────
WITH params AS (SELECT now() - interval '7 days' AS since)
SELECT m.trace->'harness'->>'question_type' AS question_type, count(*) AS turns,
       round(100.0 * count(*) FILTER (WHERE jsonb_array_length(coalesce(m.trace->'harness'->'residual', '[]'::jsonb)) > 0) / count(*), 1) AS residual_pct
FROM mindy_chat_messages m, params p
WHERE m.role = 'assistant' AND m.created_at >= p.since AND m.trace ? 'harness'
GROUP BY 1 ORDER BY turns DESC;

-- ── 4. Cost per answer per day, by model (llm_usage_log: loop + rewrites + failed loops) ────────────────────────
-- Cost rows are not linked to a message, so cost per answer = the day's research cost for a model / that model's
-- research turns that day (query 1's arms map to models). A day with cost rows but no turns, or the reverse, is a
-- logging gap: report it, never as $0.
WITH params AS (SELECT now() - interval '7 days' AS since),
cost AS (
  SELECT date_trunc('day', created_at)::date AS day, model,
         sum(cost_usd) AS cost_usd,
         count(*) FILTER (WHERE job = 'research_mode_failed') AS failed_rows,
         count(*) FILTER (WHERE cost_usd IS NULL)              AS unpriced_rows
  FROM llm_usage_log, params p
  WHERE created_at >= p.since AND tool = 'chat' AND job LIKE 'research_mode%'
  GROUP BY 1, 2
),
answers AS (
  SELECT date_trunc('day', m.created_at)::date AS day, m.trace->>'model' AS model, count(*) AS turns
  FROM mindy_chat_messages m, params p
  WHERE m.role = 'assistant' AND m.created_at >= p.since AND m.trace->>'engine' = 'research_mode'
  GROUP BY 1, 2
)
SELECT coalesce(c.day, a.day) AS day, coalesce(c.model, a.model) AS model,
       a.turns, round(c.cost_usd, 2) AS cost_usd,
       CASE WHEN a.turns > 0 AND c.cost_usd IS NOT NULL THEN round(c.cost_usd / a.turns, 4) END AS cost_per_answer,
       c.failed_rows, c.unpriced_rows
FROM cost c FULL JOIN answers a ON a.day = c.day AND a.model = c.model
ORDER BY day DESC, model;
