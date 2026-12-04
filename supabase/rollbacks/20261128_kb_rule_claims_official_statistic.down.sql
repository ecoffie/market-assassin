-- ROLLBACK for supabase/migrations/20261128_kb_rule_claims_official_statistic.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -f, or the SQL editor) ONLY if the forward migration must be reverted.
--
-- What it restores: the three CHECK constraints on public.kb_rule_claims exactly as
-- 20261127_kb_rule_claims.sql defines them (claim_id ^KB-([CX])?[0-9]+$, part A-D, legal_status without
-- 'official_statistic'). No row is read for anything but the guard below, and no row is written or deleted.
--
-- Guard: if any row already uses what the forward migration allowed (a KB-S claim id, part 'E', or
-- legal_status 'official_statistic', e.g. after scripts/kb/ingest-rules-kb.ts --go loaded KB-S1), the old
-- constraints cannot be re-added. The rollback then RAISES, the transaction rolls back, and nothing
-- changes. Remove or re-classify those rows deliberately first; this file never deletes data.
--
-- When kb_rule_claims does not exist, only the ledger row is removed.
-- One transaction: if any statement fails, nothing changes and the ledger row stays.
-- Rerunnable: running it twice leaves the same result.
-- Afterwards the ledger row is gone, so `npm run migrate` sees
-- 20261128_kb_rule_claims_official_statistic.sql as pending again.

BEGIN;

DO $$
DECLARE
  n int;
BEGIN
  IF to_regclass('public.kb_rule_claims') IS NULL THEN
    RAISE NOTICE 'kb_rule_claims does not exist; nothing to restore';
    RETURN;
  END IF;

  SELECT count(*) INTO n FROM public.kb_rule_claims
   WHERE claim_id ~ '^KB-S' OR part = 'E' OR legal_status = 'official_statistic';
  IF n > 0 THEN
    RAISE EXCEPTION 'refusing rollback: % kb_rule_claims row(s) use KB-S / part E / official_statistic; remove or re-classify them first', n;
  END IF;

  ALTER TABLE public.kb_rule_claims DROP CONSTRAINT IF EXISTS kb_rule_claims_claim_id_check;
  ALTER TABLE public.kb_rule_claims ADD CONSTRAINT kb_rule_claims_claim_id_check CHECK (claim_id ~ '^KB-([CX])?[0-9]+$');

  ALTER TABLE public.kb_rule_claims DROP CONSTRAINT IF EXISTS kb_rule_claims_part_check;
  ALTER TABLE public.kb_rule_claims ADD CONSTRAINT kb_rule_claims_part_check CHECK (part IN ('A', 'B', 'C', 'D'));

  ALTER TABLE public.kb_rule_claims DROP CONSTRAINT IF EXISTS kb_rule_claims_legal_status_check;
  ALTER TABLE public.kb_rule_claims ADD CONSTRAINT kb_rule_claims_legal_status_check CHECK (legal_status IN (
    'final_rule', 'class_deviation', 'proposed_rule', 'statute', 'withdrawn',
    'executive_order', 'omb_memo', 'agency_memo', 'regulation', 'practice', 'operational_fact'));
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261128_kb_rule_claims_official_statistic.sql';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
