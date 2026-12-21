-- Register the three eval-loop jobs merged on 2026-12-12 as dispatcher rows (working list item 6b, Eric 2026-12-12).
--
--   llm-spend-alert          #3294  daily LLM spend / failure alert (ops alert; ?dry_run=1 for a by-hand check)
--   ask-mindy-quality-sample #3303/#3313  daily quality sample of Ask Mindy answers with stored evidence from eligible
--                            owners (internal, test list, free plan)
--   purge-chat-evidence      #3313  daily purge of that evidence after 30 days. DEADLINE: evidence has been stored since
--                            #3313 went live (merged 2026-12-12 21:39 UTC), so this job must be running before
--                            2027-01-11 21:39 UTC.
--
-- ORDER: apply 20261213_ask_mindy_eval_loop_tables.sql FIRST. The purge clears reviewer notes in ask_mindy_answer_labels
-- and ask_mindy_label_overrides before it removes evidence; without those tables it stops on its first step (ok:false)
-- and purges nothing. Verify after applying: the first scheduled run of each job shows http_status 200 in cron_job_runs
-- (registered is not the same as working), and purge-chat-evidence reports ok:true.
--
-- Rows and times as written in the #3303 / #3313 PR descriptions; llm-spend-alert gets a daily slot of its own.
-- Every route authenticates with the dispatcher's Authorization: Bearer $CRON_SECRET (hasValidCronSecret).
-- Additive and idempotent: re-applying updates the rows and re-enables them.
-- Apply only with: npm run migrate -- --go --only 20261214_register_eval_loop_crons.sql   (Eric's approval; HIGH)

INSERT INTO cron_jobs (job_name, route, cron_expr, timeout_ms, enabled, notes) VALUES
  ('llm-spend-alert', '/api/cron/llm-spend-alert', '13 13 * * *', 120000, true,
   'Daily: LLM spend and failure alert across chat and MCP usage logs. Incomplete reads alert as unknown, never a quiet day. (#3294)'),
  ('ask-mindy-quality-sample', '/api/cron/ask-mindy-quality-sample', '23 14 * * *', 280000, true,
   'Daily: quality sample of Ask Mindy answers with stored evidence from eligible owners (internal, test list, free plan). Ops alert on failures or unknowns. (#3303, #3313)'),
  ('purge-chat-evidence', '/api/cron/purge-chat-evidence', '41 4 * * *', 280000, true,
   'Daily: delete Ask Mindy quality-sample evidence older than 30 days (option A retention) and clear reviewer notes with it. Alerts on failure or backlog. Must run before 2027-01-11 21:39 UTC. (#3313)')
ON CONFLICT (job_name) DO UPDATE SET
  route      = EXCLUDED.route,
  cron_expr  = EXCLUDED.cron_expr,
  timeout_ms = EXCLUDED.timeout_ms,
  enabled    = true,
  notes      = EXCLUDED.notes;
