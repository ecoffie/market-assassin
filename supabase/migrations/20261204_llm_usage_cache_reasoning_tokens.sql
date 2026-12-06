-- #2970 step 1: make LLM cost measurable.
--
-- llm_usage_log recorded only prompt_tokens and completion_tokens, so prompt-cache reads (billed at 0.01x-0.5x input),
-- cache writes (1.25x / 2x input) and reasoning tokens were invisible, and a cache-heavy call could not be priced or
-- audited. These columns record them per call. NULL means the provider did not report the count (unknown, never 0).
--
--   cached_input_tokens  prompt tokens served from the provider's cache (a subset of prompt_tokens)
--   cache_write_tokens   prompt tokens written to the cache (Anthropic; a subset of prompt_tokens)
--   reasoning_tokens     output tokens spent on reasoning/thinking (a subset of completion_tokens)
--   billed_units / billed_unit  the billing quantity for calls not billed per token (Whisper audio seconds,
--                        Perplexity requests), with cost_usd computed from it
--
-- Additive and nullable: no rewrite of the existing rows, no default backfill, nothing reads these columns yet.
-- The writer (src/lib/llm/usage-cost.ts recordLlmUsage) falls back to the old row shape while this is unapplied.
-- Rollback: supabase/rollbacks/20261204_llm_usage_cache_reasoning_tokens.down.sql

ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS cached_input_tokens INTEGER;
ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS cache_write_tokens  INTEGER;
ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS reasoning_tokens    INTEGER;
ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS billed_units        NUMERIC(14,4);
ALTER TABLE public.llm_usage_log ADD COLUMN IF NOT EXISTS billed_unit         TEXT;

NOTIFY pgrst, 'reload schema';
