-- Notice-verify eval columns on llm_usage_log: record fixture_id and eval_pass on the same row as model and cost_usd.
--
-- Additive and nullable: no rewrite of existing rows, no default backfill.
-- The writer (src/lib/llm/usage-cost.ts recordLlmUsage) omits these columns on non-eval calls and falls back cleanly
-- if this migration is not yet applied.
-- Rollback: supabase/rollbacks/20261220_llm_usage_eval_fixture.down.sql

ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS fixture_id TEXT;
ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS eval_pass  BOOLEAN;

NOTIFY pgrst, 'reload schema';
