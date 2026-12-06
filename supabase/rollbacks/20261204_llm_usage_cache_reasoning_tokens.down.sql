-- ROLLBACK for supabase/migrations/20261204_llm_usage_cache_reasoning_tokens.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Safe for the app: recordLlmUsage (src/lib/llm/usage-cost.ts) detects the missing columns and writes the old row
-- shape, so usage logging and cost_usd keep working. Nothing else reads these columns.
--
-- Data lost: the per-call cached_input_tokens, cache_write_tokens, reasoning_tokens, billed_units and billed_unit
-- recorded since the forward migration. cost_usd (computed with them) and every other column are kept.
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.
-- DROP COLUMN is catalog-only but takes a brief ACCESS EXCLUSIVE lock; lock_timeout fails fast (nothing changed)
-- instead of queueing writers. Re-run off-peak if it times out.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS cached_input_tokens;
ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS cache_write_tokens;
ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS reasoning_tokens;
ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS billed_units;
ALTER TABLE public.llm_usage_log DROP COLUMN IF EXISTS billed_unit;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261204_llm_usage_cache_reasoning_tokens.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
