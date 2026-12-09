-- GAO protest collector state (2026-12-05). DESIGN ONLY: NOT APPLIED.
-- Apply only after Eric's go and an independent review, AFTER 20261204_gao_protest_decisions.sql, with:
--   npm run migrate -- --go --only 20261205_gao_protest_collector_state.sql
--
-- /api/cron/sync-gao-protests makes at most ONE request to gao.gov per run (robots.txt Crawl-delay 420 s;
-- a cron route may run 300 s), so it keeps its place between runs in this single row: the robots.txt it
-- last read, when it last made a request, the queue of decision pages still to fetch, and its separate
-- clocks (last_poll / last_successful_check / last_data_advance). Logic: src/lib/gao-protests/collector.ts.
-- Additive and idempotent: new objects only. RLS on with no client policies; service role only.

CREATE TABLE IF NOT EXISTS public.gao_protest_collector_state (
  id          text PRIMARY KEY CHECK (id = 'default'),
  state       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.gao_protest_collector_state IS
  'Single-row state for the sync-gao-protests collector (one gao.gov request per run).';

ALTER TABLE public.gao_protest_collector_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gao_protest_collector_state FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gao_protest_collector_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gao_protest_collector_state TO service_role;
