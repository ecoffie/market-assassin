-- ROLLBACK for supabase/migrations/20261206_dod_contract_announcements.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually as the migration role (psql -v ON_ERROR_STOP=1 -f <this file>), ONLY after Eric's OK, and only
-- after the Resend inbound webhook for the DoD inbox is disabled (otherwise new emails fail and Resend retries).
--
-- One transaction: if any statement fails, nothing is changed and the ledger row stays.
-- Re-runnable: every step is guarded. No CASCADE: an object someone built on these tables makes it fail safely.
-- Data: drops every stored announcement email and award row. They can be re-received only from new emails.

BEGIN;

DROP TABLE IF EXISTS public.dod_contract_awards;
DROP TABLE IF EXISTS public.dod_contract_announcements;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261206_dod_contract_announcements.sql';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
