-- ROLLBACK for supabase/migrations/20261222_mindy_verifier.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Removes the verify functions, the schema and the mindy_verifier role. No table or customer data is touched.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.
--
-- One transaction; every step is guarded, so it is safe to re-run after a full or partial rollback. The role is
-- locked out (NOLOGIN) first, so nobody can connect while the rest is removed, and DROP OWNED revokes every grant it
-- still holds (USAGE on `verify`, EXECUTE on the functions) so DROP ROLE cannot fail on a dependency.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mindy_verifier') THEN
    ALTER ROLE mindy_verifier NOLOGIN;
  END IF;
END $$;

DROP FUNCTION IF EXISTS verify.briefing_dead_letter();
DROP FUNCTION IF EXISTS verify.cron_job_health();
DROP FUNCTION IF EXISTS verify.data_source_freshness();
DROP SCHEMA IF EXISTS verify;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mindy_verifier') THEN
    DROP OWNED BY mindy_verifier;
    DROP ROLE mindy_verifier;
  END IF;
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261222_mindy_verifier.sql';
  END IF;
END $$;

COMMIT;
