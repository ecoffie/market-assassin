-- ROLLBACK for supabase/migrations/20261220_llm_usage_eval_fixture.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Safe for the app: recordLlmUsage (src/lib/llm/usage-cost.ts) detects the missing columns and falls back to the
-- existing row shape, so usage logging and cost_usd keep working.
--
-- Data lost: per-call fixture_id and eval_pass recorded since the forward migration. cost_usd and all other columns
-- are kept.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS fixture_id;
ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS eval_pass;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261220_llm_usage_eval_fixture.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
