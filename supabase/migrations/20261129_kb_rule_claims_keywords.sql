-- kb_rule_claims.keywords: the retrieval vocabulary rankRuleClaims weighs most (Agent 4, 2026-11-29).
-- Without it, live rows ranked on text alone and verify-rules-kb passed 2 of 5 acceptance lookups.
-- Additive and idempotent; existing rows get '{}' until the ingest is re-run (npx tsx scripts/kb/ingest-rules-kb.ts --go).
-- Apply only with: npm run migrate -- --go --only 20261129_kb_rule_claims_keywords.sql

ALTER TABLE public.kb_rule_claims ADD COLUMN IF NOT EXISTS keywords text[] NOT NULL DEFAULT '{}';
