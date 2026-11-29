-- Scheduled Ask Mindy regression (Agent 4 / Eric, 2026-11-29). One row per run (status visible, so a stalled run shows),
-- one row per graded prompt. Written only by /api/cron/ask-mindy-regression with the service role.
-- Additive and idempotent. RLS on with no client policies; table privileges revoked from PUBLIC/anon/authenticated.
-- Apply only with: npm run migrate -- --go --only 20261129_ask_mindy_regression_runs.sql

CREATE TABLE IF NOT EXISTS public.ask_mindy_regression_runs (
  run_id            text PRIMARY KEY,
  status            text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  host              text NOT NULL,
  prompt_count      int  NOT NULL DEFAULT 0,
  started_at        timestamptz NOT NULL DEFAULT now(),
  last_progress_at  timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  pass_count        int,
  fail_count        int,
  ungraded_count    int,
  regression_count  int,
  alerted           boolean NOT NULL DEFAULT false,
  report            text
);
CREATE INDEX IF NOT EXISTS idx_ask_mindy_regression_runs_status ON public.ask_mindy_regression_runs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS public.ask_mindy_regression_results (
  id              bigserial PRIMARY KEY,
  run_id          text NOT NULL REFERENCES public.ask_mindy_regression_runs (run_id) ON DELETE CASCADE,
  prompt_set      text NOT NULL CHECK (prompt_set IN ('competition', 'baseline')),
  prompt_id       text NOT NULL,
  pass            boolean,              -- NULL = not graded (the turn errored or was empty), never a pass
  failed_checks   text[] NOT NULL DEFAULT '{}',
  error           text,
  answer_excerpt  text NOT NULL DEFAULT '',
  engine          text CHECK (engine IS NULL OR engine IN ('research', 'standard')),
  ms              int  NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, prompt_set, prompt_id)
);

ALTER TABLE public.ask_mindy_regression_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_regression_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ask_mindy_regression_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ask_mindy_regression_results FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ask_mindy_regression_results_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ask_mindy_regression_runs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ask_mindy_regression_results TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ask_mindy_regression_results_id_seq TO service_role;
